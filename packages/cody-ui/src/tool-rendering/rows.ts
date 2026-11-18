import { isAbsolute, relative } from "node:path";
import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { chainLines, shellChain } from "./shell.ts";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { diffPreview, diffStats } from "../diff.ts";
import {
  groupSummary,
  type Member,
  type Result,
  type Status,
} from "../groups.ts";
import {
  displayText,
  logicalLines,
  outputMetadata,
  preview,
  resultText,
  singleLine,
} from "./output.ts";

export type RenderContext = Parameters<
  NonNullable<ToolRenderers["renderCall"]>
>[2];
export interface RowContent {
  title: string;
  body: string[];
}
export interface RowPresentation {
  name: string;
  context: RenderContext;
  theme: Theme;
  toolStatus: Status;
  usesGroupPresentation: boolean;
  width: number;
}
const actions: Record<string, string> = {
  read: "Read",
  bash: "Run",
  powershell: "Run",
  grep: "Search",
  find: "Find",
  ls: "List",
  edit: "Update",
  write: "Write",
};
const statusStyle = {
  pending: ["accent", "pending"],
  running: ["accent", "running"],
  success: ["muted", "done"],
  error: ["error", "failed"],
  incomplete: ["warning", "missing result"],
} as const;
export const isShellTool = (name: string) =>
  name === "bash" || name === "powershell";

function pathLabel(path: string, cwd: string, expanded: boolean): string {
  if (expanded) return singleLine(path);
  const local = isAbsolute(path) ? relative(cwd, path) : path;
  const display = local && !local.startsWith("..") ? local : path;
  const parts = display.split(/[\\/]/);
  return singleLine(
    display.length > 60 && parts.length > 2
      ? `…/${parts.slice(-2).join("/")}`
      : display,
  );
}

function heading(
  { name, context, theme, toolStatus, width }: RowPresentation,
  inset = 0,
): string {
  const args = context.args as Record<string, unknown>;
  const path =
    typeof args.path === "string"
      ? pathLabel(args.path, context.cwd, context.expanded)
      : "";
  let target = path;
  if (isShellTool(name))
    target = `$ ${displayText(String(args.command ?? ""))}`;
  if (name === "grep" || name === "find")
    target = `${JSON.stringify(singleLine(String(args.pattern ?? "")))}${path ? ` in ${path}` : ""}`;
  if (!context.expanded && !isShellTool(name))
    target = truncateToWidth(singleLine(target), 100);
  let range = "";
  if (
    name === "read" &&
    (args.offset !== undefined || args.limit !== undefined)
  ) {
    const start = typeof args.offset === "number" ? args.offset : 1;
    range = `:${start}–${typeof args.limit === "number" ? start + args.limit - 1 : ""}`;
  }
  const [color, label] = statusStyle[toolStatus];
  const titleColor =
    color === "accent" || color === "error" ? color : "toolTitle";
  let status = theme.fg(color, label);
  if (isShellTool(name)) {
    if (toolStatus === "running") {
      const frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
      status = theme.fg(
        "accent",
        `${frames[Math.floor(Date.now() / 100) % frames.length]} running`,
      );
    } else if (toolStatus === "success" || toolStatus === "error") {
      status =
        toolStatus === "success"
          ? theme.fg("success", "✓ done")
          : theme.fg("error", "✗ failed");
      const ms = context.durationMs;
      if (ms !== undefined)
        status += theme.fg(
          "muted",
          ` · ${ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`}`,
        );
    }
  }
  if (name === "bash") {
    const command = String(args.command ?? "");
    const parts = shellChain(command);
    if (parts) {
      return [
        theme.fg("toolTitle", theme.bold("Run")) +
          theme.fg("muted", ` · ${parts.length} commands  `) +
          status,
        ...chainLines(
          parts.map(displayText),
          context.expanded ? undefined : width - inset,
          theme,
        ),
      ].join("\n");
    }
  }
  return `${theme.fg(titleColor, theme.bold(actions[name] ?? name))} ${theme.fg("text", target)}${theme.fg("muted", range)}  ${status}`;
}

function expandHint(
  { theme, context }: RowPresentation,
  label: string,
): string {
  return theme.fg("dim", context.keyHint("app.tools.expand", label));
}

function groupColor(group: Member[]) {
  for (const status of ["error", "incomplete", "running", "pending"] as const) {
    if (group.some((member) => member.status === status))
      return statusStyle[status][0];
  }
  return "muted";
}

export function buildCallRow(
  row: RowPresentation,
  member: Member | undefined,
  hasResult: boolean,
): RowContent {
  const { context, usesGroupPresentation, theme, name } = row;
  const content: RowContent = { title: "", body: [] };
  if (usesGroupPresentation && member && !context.expanded) {
    if (member.group[0] === member) {
      content.title = theme.fg(
        groupColor(member.group),
        groupSummary(member.group),
      );
      content.body.push(expandHint(row, "to expand tools"));
    }
    // When a result arrives its row takes over the command heading.
    if (isShellTool(name) && !hasResult) content.body.push(heading(row, 2));
    return content;
  }
  if (
    hasResult &&
    (context.expanded || !usesGroupPresentation || isShellTool(name))
  )
    return content;
  content.title = heading(row);
  if (!context.expanded && !usesGroupPresentation)
    content.body.push(expandHint(row, "to expand details"));
  return content;
}

function optionLines({ name, context, theme }: RowPresentation): string[] {
  const omitted = [
    "path",
    "command",
    "pattern",
    "content",
    "oldText",
    "newText",
  ];
  if (name === "read") omitted.push("offset", "limit");
  const options = Object.entries(
    context.args as Record<string, unknown>,
  ).filter(([key]) => !omitted.includes(key));
  return options.length
    ? [
        theme.fg(
          "dim",
          options
            .map(
              ([key, value]) =>
                `${key}=${singleLine(JSON.stringify(value) ?? "")}`,
            )
            .join(" · "),
        ),
      ]
    : [];
}

function resultBody(
  row: RowPresentation,
  result: Result,
  diffPreviewLines: number,
  syntaxPath: string | undefined,
  continuation: string | undefined,
): string[] {
  const { context, theme, name, toolStatus, usesGroupPresentation } = row;
  const { expanded, isPartial } = context;
  const options = { theme, expanded };
  if (toolStatus === "error")
    return preview(logicalLines(resultText(result)), {
      ...options,
      isError: true,
    });
  if (name === "edit") {
    const details = result.details as { diff?: string } | undefined;
    if (typeof details?.diff !== "string")
      return preview(logicalLines(resultText(result)), options);
    const diff = displayText(details.diff);
    const { added, removed } = diffStats(diff);
    const counts = `${theme.fg("toolDiffAdded", `+${added}`)} ${theme.fg("toolDiffRemoved", `-${removed}`)}${isPartial ? " (partial)" : ""}`;
    return [counts, ...diffPreview(diff, diffPreviewLines, expanded, theme)];
  }
  if (name === "write") {
    const { content } = context.args as Record<string, unknown>;
    if (typeof content !== "string") return [];
    const lines = logicalLines(displayText(content));
    const summary = `${isPartial ? "Writing" : "Written"} content: ${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
    return [
      theme.fg("muted", summary),
      ...preview(lines, {
        ...options,
        lineLimit: diffPreviewLines,
        syntaxPath,
      }),
    ];
  }
  if (!expanded && usesGroupPresentation) return [];
  return preview(logicalLines(resultText(result, continuation)), {
    ...options,
    syntaxPath: name === "read" ? syntaxPath : undefined,
  });
}

export function buildResultRow(
  row: RowPresentation,
  result: Result,
  diffPreviewLines: number,
  canHighlight: boolean,
): RowContent {
  const { name, context, theme, toolStatus, usesGroupPresentation } = row;
  const { notices, continuation } = outputMetadata(
    result,
    name === "read" && toolStatus !== "error",
  );
  const needsHeading =
    context.expanded ||
    !usesGroupPresentation ||
    isShellTool(name) ||
    toolStatus === "error" ||
    notices.length > 0;
  const { path } = context.args as Record<string, unknown>;
  const body = context.expanded ? optionLines(row) : [];
  body.push(
    ...resultBody(
      row,
      result,
      diffPreviewLines,
      canHighlight && typeof path === "string" ? path : undefined,
      continuation,
    ),
  );
  for (const notice of notices)
    body.push(theme.fg(notice.warning ? "warning" : "muted", notice.text));
  if (
    context.expanded &&
    !isShellTool(name) &&
    context.durationMs !== undefined
  )
    body.push(
      theme.fg("dim", `Took ${(context.durationMs / 1000).toFixed(1)}s`),
    );
  if (!context.expanded && !usesGroupPresentation)
    body.push(expandHint(row, "to expand details"));
  return { title: needsHeading ? heading(row) : "", body };
}
