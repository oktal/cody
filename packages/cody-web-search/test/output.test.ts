import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOutput } from "../src/output.ts";
import type { SearchResult } from "../src/types.ts";

function result(): SearchResult {
  return {
    provider: "openai-codex",
    model: "test",
    status: "complete",
    progress: {
      searchCalls: 1,
      successfulSearchCalls: 1,
      queries: ["query"],
      pageActions: 1,
      activity: "complete",
    },
    findings: [
      {
        text: "Fact. citeturn0search0\n\nAnother fact. [99]",
        citations: [
          {
            url: "https://example.org/cited",
            title: "Real evidence",
            start: 6,
            end: 25,
          },
        ],
      },
    ],
    discovered: [{ url: "https://example.org/not-cited", title: "Discovery" }],
    warnings: [],
  };
}

function assertReferences(text: string) {
  const [findings, sources = ""] = text.split("Cited sources:");
  const refs = [...(findings ?? "").matchAll(/\[(\d+)\]/g)].map(
    (match) => match[1],
  );
  for (const ref of refs)
    assert.match(sources, new RegExp(`\\[${ref}\\] .+ — https?://`));
}

test("numbers native citations, removes raw/fabricated markers and separates discovered URLs", () => {
  const input = result();
  input.findings[0]!.citations[0]!.end = input.findings[0]!.text.indexOf("\n");
  const output = formatOutput(input, 30000);
  assert.equal(output.truncated, false);
  assert.match(output.text, /Fact\. \[1\]/);
  assert.match(
    output.text,
    /\[1\] Real evidence — https:\/\/example.org\/cited/,
  );
  assert.match(output.text, /Discovered URLs \(not cited evidence\):/);
  assert.ok(!output.text.includes(""));
  assert.ok(!output.text.includes("[99]"));
  assertReferences(output.text);
});

test("repeated URLs reuse citation numbers across output texts with local offsets", () => {
  const input = result();
  input.findings = [
    {
      text: "First claim",
      citations: [
        { url: "https://example.org", title: "Title", start: 0, end: 11 },
      ],
    },
    {
      text: "Second claim",
      citations: [
        { url: "https://example.org", title: "Title", start: 0, end: 12 },
      ],
    },
  ];
  const output = formatOutput(input, 30000).text;
  assert.match(output, /First claim\[1\]/);
  assert.match(output, /Second claim\[1\]/);
  assert.equal(output.split(" — https://example.org").length, 2);
});

test("multiple real sources sharing a citation span are retained without duplicate annotations", () => {
  const input = result();
  const first = {
    url: "https://example.org/one",
    title: "One",
    start: 0,
    end: 5,
  };
  input.findings = [
    {
      text: "Claim",
      citations: [
        first,
        { ...first, url: "https://example.org/two", title: "Two" },
        first,
      ],
    },
  ];
  const output = formatOutput(input, 30000).text;
  assert.match(output, /Claim\[1\]\[2\]/);
  assertReferences(output);
});

test("no annotations means no invented numbered evidence from discoveries", () => {
  const input = result();
  input.findings[0]!.citations = [];
  const output = formatOutput(input, 30000).text;
  assert.ok(!output.includes("Cited sources:"));
  assert.ok(!/\[\d+\]/.test(output));
  assert.match(output, /not cited evidence/);
});

test("byte bound drops whole paragraphs together with their citations, including multibyte text", () => {
  const input = result();
  input.findings = Array.from({ length: 30 }, (_, i) => ({
    text: `Fact ${i} ${"🌐".repeat(30)}`,
    citations: [
      {
        url: `https://example.org/${i}`,
        title: `Evidence ${i}`,
        start: 0,
        end: 6,
      },
    ],
  }));
  const original = JSON.stringify(input);
  for (const limit of [512, 800, 1500, 3000, 30000]) {
    const output = formatOutput(input, limit);
    assert.ok(Buffer.byteLength(output.text) <= limit);
    assert.ok(!output.text.includes("�"));
    assertReferences(output.text);
    if (limit < 3000) assert.equal(output.truncated, true);
  }
  assert.equal(JSON.stringify(input), original);
});

test("oversized source entry never leaves a dangling citation or partial URL", () => {
  const input = result();
  input.findings[0]!.citations[0]!.title = "large".repeat(1000);
  const output = formatOutput(input, 512);
  assert.equal(output.truncated, true);
  assert.ok(!output.text.includes("[1]"));
  assert.ok(Buffer.byteLength(output.text) <= 512);
});

test("huge diagnostics and excessive newlines have fixed bounded fallback", () => {
  const input = result();
  input.warnings = ["diagnostic".repeat(10000)];
  const output = formatOutput(input, 512);
  assert.equal(output.truncated, true);
  assert.ok(Buffer.byteLength(output.text) <= 512);
  input.warnings = [];
  input.findings = [{ text: "x\n".repeat(3000), citations: [] }];
  assert.ok(formatOutput(input, 30000).text.split("\n").length <= 1800);
});

test("unsuccessful research stays explicitly provisional even when output is bounded", () => {
  const input = result();
  input.status = "disconnected";
  input.warnings = ["Stream disconnected before terminal response."];
  assert.match(
    formatOutput(input, 30000).text,
    /Provisional findings \(not a complete search\)/,
  );
  const bounded = formatOutput(input, 512);
  assert.match(bounded.text, /disconnected/);
  assertReferences(bounded.text);
});
