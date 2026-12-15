import {
  AssistantMessageComponent,
  UserMessageComponent,
  type ExtensionAPI,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Markdown,
  stripTerminalSequences,
  truncateToWidth,
} from "@earendil-works/pi-tui";

const zoneStart = "\x1b]133;A\x07";
const zoneEnd = "\x1b]133;B\x07\x1b]133;C\x07";
const decorationKey = Symbol.for("cody-ui.transcript.text");
interface Appearance {
  getTheme: (() => Theme) | undefined;
  disableStylingWithWarning: ((message: string) => void) | undefined;
}
interface Decoration {
  owner: Appearance;
  original: Markdown["render"];
}
interface MarkdownSlot {
  kind: "text" | "thinking";
  markdown: Markdown;
}

function markedLines(
  lines: readonly string[],
  width: number,
  marker: string,
  theme: Theme,
): string[] {
  const first = lines.findIndex(
    (line) => stripTerminalSequences(line).trim() !== "",
  );
  return lines.map((line, index) =>
    truncateToWidth(
      `${theme.fg(marker === "❯" ? "muted" : "accent", index === first ? marker : " ")} ${line}`,
      width,
    ),
  );
}

function decorateText(markdown: Markdown, owner: Appearance): void {
  const existing = Reflect.get(markdown, decorationKey) as
    | Decoration
    | undefined;
  if (existing) {
    existing.owner = owner;
    return;
  }
  const decoration: Decoration = { owner, original: markdown.render };
  Object.defineProperty(markdown, decorationKey, { value: decoration });
  markdown.render = function (width) {
    const theme = decoration.owner.getTheme?.();
    if (!theme || width < 3) return decoration.original.call(this, width);
    return markedLines(
      decoration.original.call(this, width - 2),
      width,
      "●",
      theme,
    );
  };
}

export function registerTranscriptMessageStyling(pi: ExtensionAPI): void {
  let dispose: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    dispose?.();
    dispose = undefined;
    if (ctx.mode !== "tui") return;
    let warned = false;
    const appearance: Appearance = {
      getTheme: () => ctx.ui.theme,
      disableStylingWithWarning(message) {
        if (warned) return;
        warned = true;
        appearance.getTheme = undefined;
        ctx.ui.notify(
          `Cody transcript styling: ${message}; keeping Pi's native layout`,
          "warning",
        );
      },
    };
    const userRender = UserMessageComponent.prototype.render;
    const assistantRender = AssistantMessageComponent.prototype.render;

    const compactUser: typeof userRender = function (
      this: UserMessageComponent,
      width,
    ) {
      const theme = appearance.getTheme?.();
      if (!theme || width < 3) return userRender.call(this, width);
      const lines = userRender.call(this, width - 2);
      if (!lines.length) return lines; // Markdown transformers can intentionally suppress a prompt.
      // Pi's user Markdown has exactly one vertical padding row on each side.
      if (
        lines.length < 3 ||
        stripTerminalSequences(lines[0]!).trim() ||
        stripTerminalSequences(lines.at(-1)!).trim()
      ) {
        appearance.disableStylingWithWarning?.(
          "the user-message padding contract changed",
        );
        return userRender.call(this, width);
      }
      const body = markedLines(lines.slice(1, -1), width, "❯", theme);
      if (lines[0]!.includes(zoneStart)) body[0] = zoneStart + body[0];
      if (lines.at(-1)!.includes(zoneEnd)) body[body.length - 1] += zoneEnd;
      return body;
    };
    const markedAssistant: typeof assistantRender = function (
      this: AssistantMessageComponent,
      width,
    ) {
      if (!appearance.getTheme) return assistantRender.call(this, width);
      // No child-tree traversal: native slots identify text separately from thinking blocks.
      const slots: unknown = Reflect.get(this, "markdownSlots");
      if (
        !Array.isArray(slots) ||
        !slots.every(
          (slot: unknown): slot is MarkdownSlot =>
            !!slot &&
            typeof slot === "object" &&
            "kind" in slot &&
            (slot.kind === "text" || slot.kind === "thinking") &&
            "markdown" in slot &&
            slot.markdown instanceof Markdown,
        )
      ) {
        appearance.disableStylingWithWarning?.(
          "the assistant Markdown-slot contract changed",
        );
        return assistantRender.call(this, width);
      }
      for (const slot of slots) {
        if (slot.kind === "text") decorateText(slot.markdown, appearance);
      }
      return assistantRender.call(this, width);
    };
    UserMessageComponent.prototype.render = compactUser;
    AssistantMessageComponent.prototype.render = markedAssistant;
    dispose = () => {
      // Existing Markdown instances become inert without retaining this session's UI callbacks.
      appearance.getTheme = undefined;
      appearance.disableStylingWithWarning = undefined;
      if (UserMessageComponent.prototype.render === compactUser)
        UserMessageComponent.prototype.render = userRender;
      if (AssistantMessageComponent.prototype.render === markedAssistant) {
        AssistantMessageComponent.prototype.render = assistantRender;
      }
    };
  });
  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
  });
}
