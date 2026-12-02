import { highlightCode } from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters,
  sliceByColumn,
  visibleWidth,
} from "@earendil-works/pi-tui";

import type { Direction } from "#tui/view/navigation";

/** Highlights workflow source without interpreting its text as terminal control sequences. */
export function highlightedSource(source: string): string[] {
  const safe = source
    .split(/\r?\n/)
    .map((line) => replaceControlCharacters(line.replaceAll("\t", "    ")))
    .join("\n");
  return highlightCode(safe, "typescript");
}

/** A scrollable, highlighted view of the workflow entry source. */
export class CodeView {
  private readonly source: string;
  private offset = 0;
  private column = 0;
  private cached: { maxWidth: number; lines: string[] } | undefined;

  constructor(source: string) {
    this.source = source;
  }

  invalidate(): void {
    this.cached = undefined;
  }

  move(direction: Direction): void {
    if (direction === "up" || direction === "down")
      this.offset = Math.max(0, this.offset + (direction === "up" ? -1 : 1));
    else
      this.column = Math.max(0, this.column + (direction === "left" ? -1 : 1));
  }

  render(width: number, height: number): string[] {
    if (!this.cached) {
      const lines = highlightedSource(this.source);
      this.cached = {
        lines,
        maxWidth: lines.reduce(
          (max, line) => Math.max(max, visibleWidth(line)),
          0,
        ),
      };
    }
    this.column = Math.min(
      this.column,
      Math.max(0, this.cached.maxWidth - width),
    );
    this.offset = Math.min(
      this.offset,
      Math.max(0, this.cached.lines.length - height),
    );
    return this.cached.lines
      .slice(this.offset, this.offset + height)
      .map((line) => sliceByColumn(line, this.column, width, true));
  }
}
