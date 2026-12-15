import { stripVTControlCharacters } from "node:util";
import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  Text,
  truncateToWidth,
  type Component,
  type MarkdownTheme,
} from "@earendil-works/pi-tui";

type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
// Nerd Fonts: Font Awesome globe.
const globe = "\uf0ac";

function clean(text: string): string {
  return stripVTControlCharacters(text).replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    "",
  );
}

function singleLine(text: string): string {
  return clean(text).replace(/\s+/gu, " ").trim();
}

/** Self-shell rows keep the terminal background and respect Pi's output padding. */
function padded(component: Component, context: RenderContext): Component {
  return {
    invalidate: () => component.invalidate(),
    render(width) {
      if (width < 1) return [];
      const pad = Math.min(context.outputPad, Math.floor((width - 1) / 2));
      const available = width - pad * 2;
      return component
        .render(available)
        .map((line) => " ".repeat(pad) + truncateToWidth(line, available));
    },
  };
}

function inline(text: string): Component {
  return { invalidate() {}, render: (width) => [truncateToWidth(text, width)] };
}

function findingsPreview(text: string, theme: Theme): Component {
  const markdown = new Markdown(text, 0, 0, markdownTheme(theme));
  return {
    invalidate: () => markdown.invalidate(),
    render(width) {
      const lines = [...markdown.render(width)];
      while (lines.length && !stripVTControlCharacters(lines[0]!).trim())
        lines.shift();
      while (lines.length && !stripVTControlCharacters(lines.at(-1)!).trim())
        lines.pop();
      if (lines.length <= 6) return lines;
      return [...lines.slice(0, 6), theme.fg("dim", "…")];
    },
  };
}

// Bind to the injected theme, not another installed copy of Pi's global theme.
function markdownTheme(theme: Theme): MarkdownTheme {
  return {
    heading: (text) => theme.fg("mdHeading", text),
    link: (text) => theme.fg("mdLink", text),
    linkUrl: (text) => theme.fg("mdLinkUrl", text),
    code: (text) => theme.fg("mdCode", text),
    codeBlock: (text) => theme.fg("mdCodeBlock", text),
    codeBlockBorder: (text) => theme.fg("mdCodeBlockBorder", text),
    quote: (text) => theme.fg("mdQuote", text),
    quoteBorder: (text) => theme.fg("mdQuoteBorder", text),
    hr: (text) => theme.fg("mdHr", text),
    listBullet: (text) => theme.fg("mdListBullet", text),
    bold: (text) => theme.bold(text),
    italic: (text) => theme.italic(text),
    strikethrough: (text) => theme.strikethrough(text),
    underline: (text) => theme.underline(text),
  };
}

function count(
  value: unknown,
  noun: string,
  plural = `${noun}s`,
): string | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? `${value} ${value === 1 ? noun : plural}`
    : undefined;
}

/** Strip only our machine-facing preamble; arbitrary errors/legacy text stay visible. */
function presentation(text: string) {
  const marker =
    /^(?:Findings:|Provisional findings \(not a complete search\):)$/m.exec(
      text,
    );
  const preamble = marker ? text.slice(0, marker.index) : "";
  const body = marker
    ? text.slice(marker.index + marker[0].length).trim()
    : text;
  const sources = body
    .split(/^Cited sources:\s*$/m)[1]
    ?.split(/^Discovered URLs /m)[0];
  return {
    findings: body
      .split(
        /^(?:Cited sources:|Discovered URLs \(not cited evidence\):)\s*$/m,
      )[0]!
      .trim(),
    sourceCount: [...(sources ?? "").matchAll(/^\[\d+\] /gm)].length,
    warnings: [...preamble.matchAll(/^Warning: (.+)$/gm)].map(
      (match) => match[1]!,
    ),
    body: body
      .replace(/^Cited sources:\s*$/m, "### Sources")
      .replace(
        /^Discovered URLs \(not cited evidence\):\s*$/m,
        "### Other URLs (not cited)",
      ),
  };
}

export const webSearchRenderers: ToolRenderers = {
  renderShell: "self",
  renderCall(args, theme, context) {
    const query =
      args &&
      typeof args === "object" &&
      "query" in args &&
      typeof args.query === "string"
        ? args.query
        : "";
    const title =
      theme.fg("accent", globe) +
      " " +
      theme.fg("toolTitle", theme.bold("Web search"));
    const heading =
      context.expanded && query
        ? new Text(`${title}\n${theme.fg("muted", clean(query))}`, 0, 0)
        : inline(
            `${title}  ${theme.fg("muted", singleLine(query) || "Preparing…")}`,
          );
    return padded(heading, context);
  },
  renderResult(result, { expanded, isPartial }, theme, context) {
    const details =
      result.details && typeof result.details === "object"
        ? (result.details as Record<string, unknown>)
        : {};
    const text = clean(
      result.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n"),
    );
    const view = presentation(text);
    const status =
      typeof details.status === "string"
        ? details.status
        : /^Web research: ([\w-]+)/.exec(text)?.[1];
    const failed =
      !isPartial &&
      (context.isError || (status !== undefined && status !== "complete"));
    const warned =
      !isPartial && (view.warnings.length > 0 || details.truncated === true);
    const color = failed
      ? "error"
      : isPartial
        ? "accent"
        : warned
          ? "warning"
          : "success";
    const label = isPartial
      ? "Searching…"
      : failed
        ? status === "incomplete" || status === "disconnected"
          ? "Incomplete"
          : "Failed"
        : status === "complete"
          ? "Done"
          : "Finished";
    const duration = context.durationMs;
    const stats = [
      count(details.searchCalls, "search", "searches"),
      !isPartial && status ? count(view.sourceCount, "source") : undefined,
      count(details.pageActions, "page"),
      typeof duration === "number"
        ? duration < 1000
          ? `${Math.round(duration)}ms`
          : `${(duration / 1000).toFixed(1)}s`
        : undefined,
      details.truncated === true ? "shortened" : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    const summary =
      theme.fg(
        color,
        `${isPartial ? "⋯" : failed ? "✗" : warned ? "!" : "✓"} ${label}`,
      ) + (stats ? theme.fg("muted", ` · ${stats}`) : "");
    const hint = !expanded
      ? context.keyHint("app.tools.expand", "to expand")
      : "";
    const container = new Container();
    container.addChild(
      inline(summary + (hint ? theme.fg("dim", `  (${hint})`) : "")),
    );
    if (isPartial) {
      if (expanded && text)
        container.addChild(
          inline(theme.fg("muted", singleLine(text.split("\n")[0]!))),
        );
    } else if (expanded) {
      for (const warning of view.warnings)
        container.addChild(new Text(theme.fg("warning", warning), 0, 0));
      if (view.body)
        container.addChild(new Markdown(view.body, 0, 0, markdownTheme(theme)));
    } else if (failed || warned || !status) {
      const reason =
        view.warnings.find((warning) => !warning.startsWith("Research ")) ??
        (status ? "" : text);
      if (reason)
        container.addChild(
          inline(theme.fg(failed ? "error" : "warning", singleLine(reason))),
        );
    }
    if (
      !expanded &&
      !isPartial &&
      !failed &&
      status === "complete" &&
      view.findings
    ) {
      container.addChild(findingsPreview(view.findings, theme));
    }
    return padded(container, context);
  },
};
