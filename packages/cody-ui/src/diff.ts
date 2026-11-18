import type { Theme } from "@earendil-works/pi-coding-agent";

/** Pi's recorded display diff prefixes changed lines with +/- before the line number. */
export function diffStats(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

export function diffPreview(
  diff: string,
  limit: number,
  expanded: boolean,
  theme: Theme,
): string[] {
  const lines = diff.split("\n");
  const count = expanded ? lines.length : Math.min(limit, lines.length);
  const shown = lines
    .slice(0, count)
    .map((line) =>
      theme.fg(
        line.startsWith("+")
          ? "toolDiffAdded"
          : line.startsWith("-")
            ? "toolDiffRemoved"
            : "toolDiffContext",
        line,
      ),
    );
  if (count < lines.length)
    shown.push(theme.fg("muted", `… ${lines.length - count} more diff lines`));
  return shown;
}
