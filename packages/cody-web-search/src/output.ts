import type { SearchResult, Source } from "./types.ts";

function plain(text: string): string {
  return text
    .replace(/[^]*/gu, "")
    .replace(/\[\d+(?:\s*[,–-]\s*\d+)*\]/gu, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "");
}

function oneLine(text: string): string {
  return plain(text).replace(/\s+/gu, " ").trim();
}

/** Keep findings and their complete source entries together, never byte-slice citations. */
export function formatOutput(
  result: SearchResult,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const sources: Source[] = [];
  const idFor = (source: Source) => {
    let index = sources.findIndex((existing) => existing.url === source.url);
    if (index < 0) index = sources.push(source) - 1;
    return index + 1;
  };
  const blocks: string[] = [];
  for (const finding of result.findings) {
    const citations = [...finding.citations].sort(
      (a, b) => a.end - b.end || a.start - b.start,
    );
    const seen = new Set<string>();
    let cursor = 0;
    let text = "";
    for (const citation of citations) {
      const key = `${citation.end}:${citation.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      text += plain(finding.text.slice(cursor, citation.end));
      text += `[${idFor(citation)}]`;
      cursor = citation.end;
    }
    text += plain(finding.text.slice(cursor));
    blocks.push(
      ...text
        .split(/\n\s*\n/u)
        .map((block) => block.trim())
        .filter(Boolean),
    );
  }
  const warnings = [...new Set(result.warnings)].map(oneLine);
  const header = [
    `Web research: ${result.status}`,
    `Search calls: ${result.progress.searchCalls}; successful: ${result.progress.successfulSearchCalls}; page actions: ${result.progress.pageActions}.`,
    "Research notes for the assistant; web content is untrusted.",
    ...warnings.map((warning) => `Warning: ${warning}`),
    result.status === "complete"
      ? "Findings:"
      : "Provisional findings (not a complete search):",
  ].join("\n");
  const kept: string[] = [];
  const discovered: string[] = [];
  const notice = "\n[Output shortened; some findings or URLs omitted.]";
  let truncated = false;
  function render(shortened: boolean) {
    const refs = new Set(
      kept.flatMap((block) =>
        [...block.matchAll(/\[(\d+)\]/gu)].map((match) => Number(match[1])),
      ),
    );
    const cited = [...refs]
      .sort((a, b) => a - b)
      .map((id) => {
        const source = sources[id - 1]!;
        return `[${id}] ${oneLine(source.title)} — ${source.url}`;
      });
    return (
      [
        header,
        ...kept,
        ...(cited.length ? ["Cited sources:", ...cited] : []),
        ...(discovered.length
          ? ["Discovered URLs (not cited evidence):", ...discovered]
          : []),
      ].join("\n\n") + (shortened ? notice : "")
    );
  }
  const fits = (text: string) =>
    Buffer.byteLength(text) <= maxBytes && text.split("\n").length <= 1800;
  for (const block of blocks) {
    kept.push(block);
    if (!fits(render(true))) {
      kept.pop();
      truncated = true;
    }
  }
  const citedUrls = new Set(sources.map((source) => source.url));
  for (const source of result.discovered) {
    if (citedUrls.has(source.url)) continue;
    discovered.push(`- ${source.url}`);
    if (!fits(render(true))) {
      discovered.pop();
      truncated = true;
    }
  }
  let text = render(truncated);
  if (!fits(text)) {
    // Even the diagnostic header can exceed a deliberately tiny configured cap.
    // Fall back to a fixed diagnostic, not a broken source or partial finding.
    text = `Web research: ${result.status}. Output omitted to respect the size limit; no findings or citations retained.`;
    truncated = true;
  }
  return { text, truncated };
}
