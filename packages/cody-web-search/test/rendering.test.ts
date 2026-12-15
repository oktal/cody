import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Theme,
  ToolExecutionComponent,
  initTheme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
  stripTerminalSequences,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { webSearchRenderers } from "../src/rendering.ts";

type Context = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
function theme(color = "#ffffff") {
  const keys = [
    "text",
    "thinkingXhigh",
    "accent",
    "toolTitle",
    "muted",
    "dim",
    "success",
    "warning",
    "error",
    "mdHeading",
    "mdLink",
    "mdLinkUrl",
    "mdCode",
    "mdCodeBlock",
    "mdCodeBlockBorder",
    "mdQuote",
    "mdQuoteBorder",
    "mdHr",
    "mdListBullet",
  ];
  return new Theme(
    Object.fromEntries(
      keys.map((key) => [key, color]),
    ) as ConstructorParameters<typeof Theme>[0],
    { selectedBg: "#000000" } as ConstructorParameters<typeof Theme>[1],
    "truecolor",
  );
}
function context(overrides: Partial<Context> = {}): Context {
  return {
    args: { query: "Compare Homer alternatives " + "with details ".repeat(50) },
    state: {},
    toolCallId: "search",
    cwd: "/tmp",
    executionStarted: true,
    argsComplete: true,
    isPartial: false,
    expanded: false,
    showImages: false,
    isError: false,
    durationMs: 27000,
    outputPad: 1,
    lastComponent: undefined,
    invalidate() {},
    keyText: () => "alt+e",
    keyHint: (_id, label) => `alt+e ${label}`,
    ...overrides,
  };
}
const text = `Web research: complete
Search calls: 2; successful: 2; page actions: 5.
Research notes for the assistant; web content is untrusted.
Findings:

## Alternatives

**Homepage** supports live widgets.[1]

| App | Configuration |
| --- | --- |
| Homepage | YAML |
| Homarr | Web UI |

Cited sources:

[1] Homepage — https://gethomepage.dev/

Discovered URLs (not cited evidence):

- https://example.org/discovered`;
const result: Result = {
  content: [{ type: "text", text }],
  details: {
    status: "complete",
    searchCalls: 2,
    successfulSearchCalls: 2,
    pageActions: 5,
    truncated: false,
  },
};
function render(value = result, ctx = context(), width = 100, th = theme()) {
  return [
    ...webSearchRenderers.renderCall!(ctx.args, th, ctx).render(width),
    ...webSearchRenderers.renderResult!(
      value,
      { expanded: ctx.expanded, isPartial: ctx.isPartial },
      th,
      ctx,
    ).render(width),
  ];
}
const plain = (lines: readonly string[]) =>
  stripTerminalSequences(lines.join("\n"));

test("collapsed search shows a bounded Markdown findings preview below the status", () => {
  const lines = render();
  const output = plain(lines);
  assert.equal(webSearchRenderers.renderShell, "self");
  assert.ok(lines.length > 2 && lines.length <= 9);
  assert.match(output, /Homepage.*supports live widgets/);
  assert.match(output, /…/);
  assert.match(output, /\uf0ac Web search.*Compare Homer alternatives/);
  assert.match(output, /✓ Done · 2 searches · 1 source · 5 pages · 27.0s/);
  assert.match(output, /alt\+e to expand/);
  assert.doesNotMatch(
    output,
    /Research notes|Findings:|discovered|https:\/\/gethomepage.dev|\*\*Homepage\*\*|\| ---/,
  );
  assert.doesNotMatch(lines.join(""), /\x1b\[48;/);
  assert.ok(
    plain([lines[0]!]).length <
      (context().args as { query: string }).query.length,
  );
});

test("short findings are shown in full without a shortening marker or source-list dump", () => {
  const value = {
    ...result,
    content: [
      {
        type: "text" as const,
        text: text.replace(
          /## Alternatives[\s\S]*?Cited sources:/,
          "**Homepage** supports live widgets.[1]\n\nCited sources:",
        ),
      },
    ],
  };
  const output = plain(
    render(value, context({ args: { query: "Homer alternatives" } })),
  );
  assert.match(output, /Homepage supports live widgets/);
  assert.doesNotMatch(output, /…|Cited sources|Other URLs|discovered/);
});

test("expanded view formats Markdown and sources, restores full query and omits machine preamble", () => {
  const output = plain(render(result, context({ expanded: true })));
  assert.match(output, /with details/);
  assert.match(output, /Alternatives/);
  assert.match(output, /Homepage.*supports live widgets/);
  assert.match(output, /Sources/);
  assert.match(output, /https:\/\/gethomepage.dev/);
  assert.match(output, /Other URLs \(not cited\)/);
  assert.doesNotMatch(
    output,
    /\*\*Homepage\*\*|## Alternatives|\| ---|Web research:|Research notes for/,
  );
});

test("streaming and initial argument states remain compact without claiming completion", () => {
  const partial: Result = {
    content: [
      { type: "text", text: "Search: homepage alternatives\nSearches: 1" },
    ],
    details: { status: "running", searchCalls: 1, pageActions: 0 },
  };
  const output = plain(
    render(partial, context({ isPartial: true, durationMs: undefined })),
  );
  assert.match(output, /Searching… · 1 search · 0 pages/);
  assert.doesNotMatch(output, /Done|source|27.0s/);
  assert.equal(output.split("\n").length, 2);
  assert.match(
    plain(render(partial, context({ isPartial: true, expanded: true }))),
    /Search: homepage alternatives/,
  );
  assert.match(
    plain(render(partial, context({ args: {}, isPartial: true }))),
    /Preparing…/,
  );
});

test("failed, incomplete, uncited and shortened research keep diagnostics visible while collapsed", () => {
  for (const status of ["error", "incomplete", "disconnected", "no-search"]) {
    const value: Result = {
      content: [
        {
          type: "text",
          text: text.replace(
            "Findings:",
            "Warning: Codex request failed (HTTP 429).\nFindings:",
          ),
        },
      ],
      details: { status },
    };
    const output = plain(render(value));
    assert.match(output, /Failed|Incomplete/);
    assert.match(output, /HTTP 429/);
    assert.doesNotMatch(output, /✓ Done|supports live widgets/);
  }
  const warning = {
    ...result,
    content: [
      {
        type: "text" as const,
        text: text.replace(
          "Findings:",
          "Warning: No usable native URL citations were returned.\nFindings:",
        ),
      },
    ],
  };
  assert.match(plain(render(warning)), /No usable native URL citations/);
  const shortened = {
    ...result,
    details: { ...result.details, truncated: true },
  };
  assert.match(plain(render(shortened)), /! Done.*shortened/);
});

test("thrown errors and historical results without details do not disappear or invent search counts", () => {
  const error: Result = {
    content: [{ type: "text", text: "Missing Codex login. Use /login." }],
    details: undefined,
  };
  const output = plain(render(error, context({ isError: true })));
  assert.match(output, /Failed/);
  assert.match(output, /Use \/login/);
  assert.doesNotMatch(output, /0 searches|0 sources|✓/);
  const legacy = { ...result, details: undefined };
  assert.match(plain(render(legacy)), /Done.*1 source/);
  assert.match(plain(render(legacy, context({ expanded: true }))), /Homepage/);
});

test("every slot fits narrow and resized widths, Unicode and output padding", () => {
  for (const expanded of [false, true]) {
    for (const width of [1, 2, 5, 20, 50, 120]) {
      const lines = render(
        result,
        context({
          expanded,
          outputPad: 2,
          args: { query: "查找 😀 dashboard ".repeat(10) },
        }),
        width,
      );
      if (!expanded) assert.ok(lines.length <= 9);
      assert.ok(
        lines.every((line) => visibleWidth(line) <= width),
        `width ${width}, expanded ${expanded}`,
      );
    }
  }
  assert.deepEqual(
    webSearchRenderers.renderCall!({}, theme(), context()).render(0),
    [],
  );
});

test("query and remote text cannot inject terminal control sequences; colors use injected theme", () => {
  const dirty: Result = {
    content: [
      {
        type: "text",
        text: "\x1b[31mHTTP failure\x1b[0m\x1b]52;c;ZXZpbA==\x07",
      },
    ],
    details: undefined,
  };
  const ctx = context({
    args: { query: "safe\x1b[2J\nquery\x1b]0;bad-title\x07" },
    isError: true,
  });
  const lines = render(dirty, ctx);
  assert.match(plain(lines), /safe query/);
  assert.match(plain(lines), /HTTP failure/);
  assert.doesNotMatch(lines.join(""), /\x1b\[2J|\x1b\[31m|\x1b\]52|bad-title/);
  assert.notEqual(
    render(result, context({ expanded: true }), 100, theme("#ffffff")).join(""),
    render(result, context({ expanded: true }), 100, theme("#ff0000")).join(""),
  );
});

test("Pi native tool lifecycle renders collapsed/expanded results without falling back to raw output", () => {
  initTheme("dark", false);
  const row = new ToolExecutionComponent(
    "web_search",
    "id",
    { query: "Homer alternatives" },
    {},
    {
      name: "web_search",
      label: "Web search",
      description: "Research",
      parameters: Type.Object({ query: Type.String() }),
      execute: async () => result,
      ...webSearchRenderers,
    },
    { requestRender() {} } as TUI,
    "/tmp",
  );
  row.markExecutionStarted();
  row.updateResult({ ...result, isError: false, durationMs: 27000 }, false);
  assert.match(plain(row.render(100)), /Web search.*Homer alternatives/);
  assert.doesNotMatch(plain(row.render(100)), /Findings:|Research notes/);
  row.setExpanded(true);
  assert.match(plain(row.render(100)), /Homepage/);
  row.setExpanded(false);
  assert.match(plain(row.render(100)), /Homepage.*supports live widgets/);
  assert.ok(row.render(100).length <= 10);
});
