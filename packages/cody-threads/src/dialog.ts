import type {
  ExtensionContext,
  KeybindingsManager,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Input,
  matchesKey,
  truncateToWidth,
  type Component,
  type Focusable,
  type TUI,
} from "@earendil-works/pi-tui";

export interface ThreadChoice {
  title: string;
  context: "full" | "summary";
}

class ThreadDialogWidget implements Component, Focusable {
  private readonly input = new Input();
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keys: KeybindingsManager;
  private readonly done: (choice: ThreadChoice | undefined) => void;
  private readonly signal: AbortSignal | undefined;
  private row = 0;
  private summary = false;
  private hasFocus = false;
  private finished = false;
  private readonly abort = () => this.finish(undefined);

  constructor(
    tui: TUI,
    theme: Theme,
    keys: KeybindingsManager,
    done: (choice: ThreadChoice | undefined) => void,
    title: string,
    signal?: AbortSignal,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.keys = keys;
    this.done = done;
    this.signal = signal;
    this.input.handleInput(
      `\x1b[200~${title.replace(/[\x00-\x1f\x7f]/g, " ")}\x1b[201~`,
    );
    this.input.onSubmit = () => {
      this.row = 1;
      this.syncTitleFocus();
    };
    signal?.addEventListener("abort", this.abort, { once: true });
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.syncTitleFocus();
  }

  render(width: number): string[] {
    this.syncTitleFocus();
    const contentWidth = Math.max(1, width - 4);
    return this.drawFrame(
      [
        "",
        this.theme.fg("accent", "New thread"),
        "",
        ...this.renderTitleInput(contentWidth),
        "",
        ...this.renderContextChoices(contentWidth),
        "",
        ...this.renderActions(contentWidth),
        this.renderHint(contentWidth),
        "",
      ],
      width,
    );
  }

  handleInput(data: string): void {
    if (this.finished) return;
    if (
      this.keys.matches(data, "tui.select.cancel") ||
      matchesKey(data, "ctrl+c")
    ) {
      this.finish(undefined);
      return;
    }
    if (
      this.keys.matches(data, "tui.input.tab") ||
      this.keys.matches(data, "tui.select.down")
    ) {
      this.row = (this.row + 1) % 4;
    } else if (
      matchesKey(data, "shift+tab") ||
      this.keys.matches(data, "tui.select.up")
    ) {
      this.row = (this.row + 3) % 4;
    } else if (
      this.row === 1 &&
      (data === " " || matchesKey(data, "left") || matchesKey(data, "right"))
    ) {
      this.summary = !this.summary;
    } else if (this.row > 0 && this.keys.matches(data, "tui.select.confirm")) {
      this.confirmSelection();
      if (this.finished) return;
    } else if (this.row === 0) {
      this.input.handleInput(data);
    }
    this.syncTitleFocus();
    this.tui.requestRender();
  }

  invalidate(): void {
    this.input.invalidate();
  }

  dispose(): void {
    this.signal?.removeEventListener("abort", this.abort);
  }

  private syncTitleFocus(): void {
    this.input.focused = this.hasFocus && this.row === 0;
  }

  private renderTitleInput(width: number): string[] {
    return ["What is the thread about?", ...this.input.render(width)];
  }

  private renderContextChoices(width: number): string[] {
    const heading = `${this.row === 1 ? ">" : " "} Context`;
    const full = `(${this.summary ? " " : "●"}) Full conversation`;
    const summary = `(${this.summary ? "●" : " "}) Summary`;
    return width < 65
      ? [heading, `  ${full}`, `  ${summary}`]
      : [`${heading}  ${full}  ${summary}`];
  }

  private renderActions(width: number): string[] {
    const create = `${this.row === 2 ? ">" : " "} [ Create thread ]`;
    const cancel = `${this.row === 3 ? ">" : " "} [ Cancel ]`;
    return width < 48 ? [create, cancel] : [`${create}    ${cancel}`];
  }

  private renderHint(width: number): string {
    return this.theme.fg(
      "dim",
      width < 60
        ? "Tab move · Space choose · Esc cancel"
        : "Tab/↑↓ move · ←→/Space context · Enter select · Esc cancel",
    );
  }

  private drawFrame(lines: string[], width: number): string[] {
    if (width < 5)
      return lines.map((line) => truncateToWidth(line, Math.max(1, width)));
    const contentWidth = Math.max(1, width - 4);
    const border = (text: string) => this.theme.fg("border", text);
    return [
      border(`╭${"─".repeat(width - 2)}╮`),
      ...lines.map(
        (line) =>
          border("│") +
          ` ${truncateToWidth(line, contentWidth, "", true)} ` +
          border("│"),
      ),
      border(`╰${"─".repeat(width - 2)}╯`),
    ];
  }

  private confirmSelection(): void {
    if (this.row === 1) this.row = 2;
    else if (this.row === 3) this.finish(undefined);
    else {
      const title = this.input.getValue().trim();
      if (title)
        this.finish({ title, context: this.summary ? "summary" : "full" });
      else this.row = 0;
    }
  }

  private finish(choice: ThreadChoice | undefined): void {
    if (this.finished) return;
    this.finished = true;
    this.dispose();
    this.done(choice);
  }
}

/** Asks for a thread title and whether to keep full history or a summary. */
export async function showThreadDialog(
  ctx: ExtensionContext,
  title: string,
  signal?: AbortSignal,
): Promise<ThreadChoice | undefined> {
  if (ctx.mode !== "tui")
    throw new Error("Thread creation requires Pi's interactive TUI.");
  signal?.throwIfAborted();
  return ctx.ui.custom<ThreadChoice | undefined>(
    (tui, theme, keys, done) =>
      new ThreadDialogWidget(tui, theme, keys, done, title, signal),
    {
      overlay: true,
      blocked: { kind: "question", message: "New thread" },
      overlayOptions: {
        anchor: "center",
        width: 76,
        maxHeight: "100%",
        margin: 1,
      },
    },
  );
}
