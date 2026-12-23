import { highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import { diffLines } from "diff";
import {
  replaceControlCharacters,
  sliceByColumn,
  visibleWidth,
} from "@earendil-works/pi-tui";

import type { WorkflowModule } from "#graph/types";
import type { Direction } from "./navigation.ts";

/** Highlights workflow source without interpreting its text as terminal control sequences. */
export function highlightedSource(source: string): string[] {
  const safe = source
    .split(/\r?\n/)
    .map((line) => replaceControlCharacters(line.replaceAll("\t", "    ")))
    .join("\n");
  return highlightCode(safe, "typescript");
}

/** A highlighted source line and whether a patch added or removed it. */
interface CodeLine {
  readonly text: string;
  readonly change?: "added" | "removed";
}

/** Highlights the source, interleaving any lines that patches removed. */
function codeLines({ source, original }: WorkflowModule): CodeLine[] {
  const current = highlightedSource(source);
  if (original === undefined) return current.map((text) => ({ text }));
  const previous = highlightedSource(original);
  let before = 0;
  let after = 0;
  return diffLines(original, source).flatMap(({ count, added, removed }) => {
    if (removed)
      return previous
        .slice(before, (before += count))
        .map((text) => ({ text, change: "removed" as const }));
    const lines = current.slice(after, (after += count));
    if (added) return lines.map((text) => ({ text, change: "added" as const }));
    before += count;
    return lines.map((text) => ({ text }));
  });
}

/** A scrollable, highlighted view of the workflow source that marks patched lines. */
export class CodeView {
  private readonly module: WorkflowModule;
  private readonly theme: Theme;
  /** The first line shown; unset until a patched source has scrolled to its first change. */
  private offset: number | undefined;
  /** The furthest the last rendered view could scroll down. */
  private maxOffset = 0;
  private column = 0;
  private cached: { maxWidth: number; lines: CodeLine[] } | undefined;

  constructor(module: WorkflowModule, theme: Theme) {
    this.module = module;
    this.theme = theme;
  }

  invalidate(): void {
    this.cached = undefined;
  }

  move(direction: Direction): void {
    if (direction === "up" || direction === "down")
      this.offset = Math.max(
        0,
        (this.offset ?? 0) + (direction === "up" ? -1 : 1),
      );
    else
      this.column = Math.max(0, this.column + (direction === "left" ? -1 : 1));
  }

  /**
   * Scrolls to the next or previous group of changed lines, wrapping at the ends.
   * Does nothing when no lines changed.
   */
  jump(step: 1 | -1): void {
    const lines = this.cached?.lines ?? [];
    const starts = lines.flatMap(({ change }, i) =>
      change && !lines[i - 1]?.change
        ? [Math.min(this.maxOffset, Math.max(0, i - 3))]
        : [],
    );
    if (starts.length === 0) return;
    const from = this.offset ?? 0;
    this.offset =
      step === 1
        ? (starts.find((start) => start > from) ?? starts[0])
        : (starts.findLast((start) => start < from) ?? starts.at(-1));
  }

  render(fullWidth: number, height: number): string[] {
    const patched = this.module.original !== undefined;
    const width = Math.max(1, fullWidth - (patched ? 2 : 0));
    if (!this.cached) {
      const lines = codeLines(this.module);
      this.cached = {
        lines,
        maxWidth: lines.reduce(
          (max, line) => Math.max(max, visibleWidth(line.text)),
          0,
        ),
      };
    }
    this.offset ??= Math.max(
      0,
      this.cached.lines.findIndex(({ change }) => change) - 3,
    );
    this.column = Math.min(
      this.column,
      Math.max(0, this.cached.maxWidth - width),
    );
    this.maxOffset = Math.max(0, this.cached.lines.length - height);
    this.offset = Math.min(this.offset, this.maxOffset);
    return this.cached.lines
      .slice(this.offset, this.offset + height)
      .map(({ text, change }) => {
        const line = sliceByColumn(text, this.column, width, true);
        if (!patched) return line;
        if (!change) return `  ${line}`;
        const padded =
          line + " ".repeat(Math.max(0, width - visibleWidth(line)));
        return change === "added"
          ? this.theme.bg(
              "toolSuccessBg",
              this.theme.fg("toolDiffAdded", "+ ") + padded,
            )
          : this.theme.bg(
              "toolErrorBg",
              this.theme.fg("toolDiffRemoved", "- ") + padded,
            );
      });
  }
}
