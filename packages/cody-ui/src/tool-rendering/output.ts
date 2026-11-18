import {
  getLanguageFromPath,
  highlightCode,
  type BashToolDetails,
  type FindToolDetails,
  type GrepToolDetails,
  type LsToolDetails,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Result } from "../groups.ts";

export function displayText(text: string): string {
  return stripTerminalSequences(text)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
    .replace(/\t/g, "    ");
}
export const singleLine = (text: string) =>
  displayText(text).replace(/\n/g, " ");

function readContinuation(result: Result): string | undefined {
  const block = result.content.at(-1);
  if (block?.type !== "text") return;
  const text = displayText(block.text).trimEnd();
  const last = text.slice(text.lastIndexOf("\n") + 1);
  const details = result.details as
    | { truncation?: { firstLineExceedsLimit?: boolean } }
    | undefined;
  if (
    /^\[(?:Showing lines \d+-\d+ of \d+(?: \([^\n]* limit\))?\.|\d+ more lines in file\.) Use offset=\d+ to continue\.\]$/.test(
      last,
    )
  )
    return last;
  if (
    details?.truncation?.firstLineExceedsLimit &&
    /^\[Line \d+ is .+, exceeds .+ limit\. Use bash: .+\]$/.test(last)
  )
    return last;
}

export function outputMetadata(
  result: Result,
  includeReadContinuation: boolean,
) {
  const notices: { text: string; warning: boolean }[] = [];
  const warn = (text: string) => notices.push({ text, warning: true });
  const info = (text: string) => notices.push({ text, warning: false });
  const details = result.details as
    | (BashToolDetails & FindToolDetails & GrepToolDetails & LsToolDetails)
    | undefined;
  const continuation = includeReadContinuation
    ? readContinuation(result)
    : undefined;
  const truncation = details?.truncation;
  if (continuation) warn(continuation);
  else if (truncation?.truncated)
    warn(
      `Tool output truncated by ${truncation.truncatedBy}: ${truncation.outputLines}/${truncation.totalLines} lines available`,
    );
  if (details?.matchLimitReached)
    warn(`Match limit reached: ${details.matchLimitReached}`);
  if (details?.resultLimitReached)
    warn(`Result limit reached: ${details.resultLimitReached}`);
  if (details?.entryLimitReached)
    warn(`Entry limit reached: ${details.entryLimitReached}`);
  if (details?.linesTruncated)
    warn("Some output lines were truncated by the tool");
  if (details?.fullOutputPath)
    info(`Full output: ${singleLine(details.fullOutputPath)}`);
  const images = result.content.filter(
    (block) => block.type === "image",
  ).length;
  if (images)
    info(
      `${images} image${images === 1 ? "" : "s"} (shown below when supported)`,
    );
  return { notices, continuation };
}

export function resultText(result: Result, continuation?: string): string {
  const text = result.content
    .flatMap((block) =>
      block.type === "text" ? [displayText(block.text)] : [],
    )
    .join("\n");
  return continuation
    ? text.trimEnd().slice(0, -continuation.length).replace(/\n+$/, "")
    : text;
}

export const logicalLines = (text: string) =>
  text ? text.replace(/\n$/, "").split("\n") : [];

interface PreviewOptions {
  expanded: boolean;
  theme: Theme;
  lineLimit?: number;
  syntaxPath?: string | undefined;
  isError?: boolean;
}
export function preview(
  lines: string[],
  { theme, expanded, lineLimit = 6, syntaxPath, isError }: PreviewOptions,
): string[] {
  const shown = expanded ? lines : lines.slice(0, lineLimit);
  if (!lines.length) return [];
  const language = syntaxPath && getLanguageFromPath(syntaxPath);
  const rendered =
    language && shown.length
      ? highlightCode(shown.join("\n"), language)
      : shown.map((line) => theme.fg(isError ? "error" : "text", line));
  if (shown.length < lines.length)
    rendered.push(
      theme.fg(
        "dim",
        `… ${lines.length - shown.length} preview lines hidden · expand to view`,
      ),
    );
  return rendered;
}
