import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { RowContent } from "./rows.ts";

/** Cache immutable text by content, then its wrapped terminal lines by width. */
export class RowLayout {
  private title = "";
  private body = "";
  private header = new Text("", 0, 0);
  private output = new Text("", 0, 0);
  private width: number | undefined;
  private lines: string[] = [];

  update(content: RowContent): void {
    const body = content.body.join("\n");
    if (this.title === content.title && this.body === body) return;
    this.title = content.title;
    this.body = body;
    this.header.setText(this.title);
    this.output.setText(body);
    this.width = undefined;
  }

  render(width: number, pad: number, theme: Theme): string[] {
    if (width === this.width) return this.lines;
    const padding = " ".repeat(Math.min(pad, Math.max(0, width - 1)));
    const available = Math.max(1, width - padding.length * 2);
    const wrap = (text: Text, columns: number, prefix: string) =>
      text
        .render(columns)
        .map((line) => truncateToWidth(padding + prefix + line, width));
    this.lines = this.title ? wrap(this.header, available, "") : [];
    if (this.body)
      this.lines.push(
        ...wrap(this.output, Math.max(1, available - 2), theme.fg("dim", "│ ")),
      );
    this.width = width;
    return this.lines;
  }
}
