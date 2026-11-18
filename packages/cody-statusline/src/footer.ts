import type {
  ExtensionAPI,
  ReadonlyFooterDataProvider,
} from "@earendil-works/pi-coding-agent";
import {
  truncateToWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  collectSessionData,
  type SessionData,
  type SessionDataSource,
} from "cody-core";
import { style } from "./index.ts";

export class StatuslineFooter implements Component {
  private ctx: SessionDataSource;
  private readonly pi: Pick<ExtensionAPI, "getThinkingLevel">;
  private readonly data: ReadonlyFooterDataProvider;
  private readonly tui: Pick<TUI, "requestRender">;
  private readonly format: (session: SessionData) => string;
  private readonly unsubscribe: () => void;
  private dirty = true;
  private disposed = false;
  private lines: string[] = [];

  constructor(
    ctx: SessionDataSource,
    pi: Pick<ExtensionAPI, "getThinkingLevel">,
    data: ReadonlyFooterDataProvider,
    tui: Pick<TUI, "requestRender">,
    format: (session: SessionData) => string,
  ) {
    this.ctx = ctx;
    this.pi = pi;
    this.data = data;
    this.tui = tui;
    this.format = format;
    this.unsubscribe = data.onBranchChange(() => this.update(this.ctx));
  }

  update(ctx: SessionDataSource): void {
    if (this.disposed) return;
    this.ctx = ctx;
    this.dirty = true;
    this.tui.requestRender();
  }

  invalidate(): void {
    this.dirty = true;
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    if (this.dirty) {
      this.dirty = false;
      try {
        const sessionData = collectSessionData(
          this.ctx,
          this.pi.getThinkingLevel(),
          this.data.getGitBranch(),
        );
        const output = this.format(sessionData);
        this.lines = output === "" ? [] : output.split(/\r?\n/);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.lines = [
          style.red(`Statusline error: ${message.replace(/[\r\n]/g, " ")}`),
        ];
      }
    }
    const lines = [...this.lines];
    // Preserve other extensions' native setStatus() messages independently of the formatter.
    const statuses = [...this.data.getExtensionStatuses().values()].filter(
      Boolean,
    );
    if (statuses.length > 0) lines.push(...statuses.join(" ").split(/\r?\n/));
    return lines.map((line) => truncateToWidth(line, width, ""));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
  }
}
