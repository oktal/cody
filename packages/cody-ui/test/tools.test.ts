import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  SessionManager,
  Theme,
  ToolExecutionComponent,
  initTheme,
  truncateHead,
  type ExtensionAPI,
  type ToolInfo,
  type ToolRendererResolver,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
  stripTerminalSequences,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { installTools } from "../src/tools.ts";
import { outputMetadata } from "../src/tool-rendering/output.ts";

test("structured output limits, recovery paths and images survive both expansion states", () => {
  const result = {
    content: [
      { type: "text" as const, text: "available" },
      { type: "image" as const, data: "AA==", mimeType: "image/png" },
    ],
    details: {
      truncation: truncateHead("one\ntwo\nthree", { maxLines: 1 }),
      fullOutputPath: "/remote/full-output",
      matchLimitReached: 17,
      linesTruncated: true,
    },
  };
  for (const includeText of [false, true]) {
    const { notices } = outputMetadata(result, includeText);
    assert.ok(
      notices.some((notice) => notice.warning && notice.text.includes("1/3")),
    );
    assert.ok(
      notices.some(
        (notice) =>
          !notice.warning && notice.text.includes("/remote/full-output"),
      ),
    );
    assert.ok(
      notices.some((notice) => notice.warning && notice.text.includes("17")),
    );
    assert.ok(
      notices.some(
        (notice) => !notice.warning && notice.text.includes("image"),
      ),
    );
  }
  assert.deepEqual(
    outputMetadata(
      { content: [], details: { truncation: truncateHead("one") } },
      true,
    ).notices,
    [],
  );
});

function setup(
  grouping: "consecutive" | "individual" = "consecutive",
  diffPreviewLines = 0,
) {
  let resolver: ToolRendererResolver | undefined;
  const pi = {
    on() {
      return () => {};
    },
    getAllTools() {
      return ["read", "bash", "powershell", "grep", "edit", "write"].map(
        (name) => ({ name, sourceInfo: { source: "builtin" } }),
      ) as ToolInfo[];
    },
    registerToolRenderer(value: ToolRendererResolver) {
      resolver = value;
    },
  } as unknown as ExtensionAPI;
  const groups = installTools(pi, { grouping, diffPreviewLines });
  const foreground = Object.fromEntries(
    [
      "toolTitle",
      "toolOutput",
      "toolDiffAdded",
      "toolDiffRemoved",
      "toolDiffContext",
      "warning",
      "success",
      "error",
      "accent",
      "muted",
      "dim",
      "text",
      "thinkingXhigh",
    ].map((key) => [key, "#ffffff"]),
  );
  const theme = new Theme(
    foreground as ConstructorParameters<typeof Theme>[0],
    { selectedBg: "#000000" } as ConstructorParameters<typeof Theme>[1],
    "truecolor",
  );
  type Context = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
  interface RenderOptions {
    details?: unknown;
    isError?: boolean;
    expanded?: boolean;
  }
  const render = (
    name: string,
    args: Record<string, unknown>,
    output: string,
    { details, isError = false, expanded = true }: RenderOptions = {},
  ) => {
    const renderer = resolver!(name, () => undefined)!;
    const context: Context = {
      toolCallId: "export-call",
      args,
      state: {},
      cwd: "/remote",
      executionStarted: true,
      argsComplete: true,
      isPartial: true,
      expanded: false,
      showImages: false,
      isError: false,
      durationMs: undefined,
      outputPad: 1,
      lastComponent: undefined,
      invalidate() {},
      keyText() {
        return "ctrl+e";
      },
      keyHint() {
        return "ctrl+e";
      },
    };
    // Export consumes the call immediately, before it invokes either result slot.
    renderer.renderCall!(args, theme, context).render(100);
    const resultContext = { ...context, expanded, isPartial: false, isError };
    return renderer.renderResult!(
      { content: [{ type: "text", text: output }], details },
      { expanded, isPartial: false },
      theme,
      resultContext,
    );
  };
  return {
    render,
    groups,
    theme,
    resolve: (name: string) => resolver!(name, () => undefined),
  };
}

test("standalone result slots preserve recorded arguments, output, errors and diffs", () => {
  const fixture = setup();
  const render = (...args: Parameters<typeof fixture.render>) =>
    stripTerminalSequences(
      fixture
        .render(...args)
        .render(100)
        .join("\n"),
    );
  const read = render(
    "read",
    { path: "/remote/recorded" },
    "RECORDED_READ_OUTPUT",
  );
  assert.ok(read.includes("/remote/recorded"));
  assert.ok(read.includes("RECORDED_READ_OUTPUT"));
  const edit = render("edit", { path: "/remote/not-on-disk" }, "applied", {
    details: { diff: "-1 REMOVED_RECORD\n+1 ADDED_RECORD" },
  });
  assert.ok(edit.includes("REMOVED_RECORD"));
  assert.ok(edit.includes("ADDED_RECORD"));
  assert.ok(
    render(
      "write",
      { path: "/remote/written", content: "WRITTEN_RECORD" },
      "written",
    ).includes("WRITTEN_RECORD"),
  );
  assert.ok(
    render("read", { path: "/remote/failed" }, "RECORDED_FAILURE", {
      isError: true,
    }).includes("RECORDED_FAILURE"),
  );
});

test("zero write preview hides source, while expansion preserves recorded content", () => {
  const { render } = setup();
  const content = "FIRST_WRITTEN_LINE\n\nLAST_WRITTEN_LINE\n";
  const collapsed = stripTerminalSequences(
    render("write", { content }, "written", { expanded: false })
      .render(100)
      .join("\n"),
  );
  assert.ok(
    !collapsed.includes("FIRST_WRITTEN_LINE") &&
      !collapsed.includes("LAST_WRITTEN_LINE"),
  );
  const expanded = stripTerminalSequences(
    render("write", { content }, "written", { expanded: true })
      .render(100)
      .join("\n"),
  );
  assert.ok(
    expanded.includes("FIRST_WRITTEN_LINE") &&
      expanded.includes("LAST_WRITTEN_LINE"),
  );
});

test("collapsed read preserves recovery instructions without promoting ordinary matches", () => {
  const { render, groups } = setup();
  groups.observeMessage({
    role: "assistant",
    api: "openai-responses",
    provider: "test",
    model: "test",
    stopReason: "toolUse",
    timestamp: 0,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    content: [
      { type: "toolCall", name: "read", id: "export-call", arguments: {} },
    ],
  });
  assert.deepEqual(
    render("read", {}, "truncate some output", { expanded: false }).render(100),
    [],
  );
  const notice =
    "[Line 1 is 80KB, exceeds 50KB limit. Use bash: sed -n '1p' file | head -c 51200]";
  assert.ok(
    stripTerminalSequences(
      render("read", {}, notice, {
        details: { truncation: { firstLineExceedsLimit: true } },
        expanded: false,
      })
        .render(100)
        .join(""),
    ).includes(notice),
  );
});

test("raw tool-controlled styling and controls do not survive rendering", () => {
  const { render } = setup();
  const input = "before\x1b[31mafter\x07";
  for (const row of [
    render("read", { path: input }, input, { isError: true }),
    render("edit", {}, "", { details: { diff: `+1 ${input}` } }),
    render("write", { content: input }, ""),
  ]) {
    const raw = row.render(100).join("\n");
    assert.ok(!raw.includes("\x1b[31m") && !raw.includes("\x07"));
    assert.ok(stripTerminalSequences(raw).includes("beforeafter"));
  }
});

test("Pi HTML export embeds Cody's expanded grep result", async () => {
  const { theme, resolve } = setup();
  // Pi 1.5.2 does not expose its HTML exporter as a package subpath.
  const base = import.meta.resolve("@earendil-works/pi-coding-agent");
  const { createToolHtmlRenderer } = await import(
    new URL("./core/export-html/tool-renderer.js", base).href
  );
  const { exportSessionToHtml } = await import(
    new URL("./core/export-html/index.js", base).href
  );
  const dir = mkdtempSync(join(tmpdir(), "cody-export-"));
  const previousDir = process.env.PI_PACKAGE_DIR;
  try {
    // Use assets from the tested dependency, not from an enclosing Pi CLI installation.
    process.env.PI_PACKAGE_DIR = fileURLToPath(new URL("../", base));
    const session = SessionManager.create(dir, dir);
    session.appendMessage({
      role: "assistant",
      api: "openai-responses",
      provider: "test",
      model: "test",
      timestamp: 0,
      stopReason: "toolUse",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      content: [
        {
          type: "toolCall",
          id: "g",
          name: "grep",
          arguments: { pattern: "needle" },
        },
      ],
    });
    session.appendMessage({
      role: "toolResult",
      toolName: "grep",
      toolCallId: "g",
      content: [{ type: "text", text: "FOUND_RECORD" }],
      isError: false,
      timestamp: 1,
    });
    const file = await exportSessionToHtml(session, undefined, {
      outputPath: join(dir, "session.html"),
      themeName: "dark",
      toolRenderer: createToolHtmlRenderer({
        getToolRenderers: resolve,
        theme,
        cwd: dir,
      }),
    });
    const encoded = readFileSync(file, "utf8").match(
      /id="session-data" type="application\/json">([^<]+)/,
    )![1]!;
    const { renderedTools } = JSON.parse(
      Buffer.from(encoded, "base64").toString(),
    );
    assert.match(renderedTools.g.resultHtmlExpanded, /needle/);
    assert.match(renderedTools.g.resultHtmlExpanded, /FOUND_RECORD/);
  } finally {
    if (previousDir === undefined) delete process.env.PI_PACKAGE_DIR;
    else process.env.PI_PACKAGE_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collapsed successes stay hidden even before history grouping is available", () => {
  const { render } = setup();
  const output =
    "PRIVATE_BODY_ONE\nPRIVATE_BODY_TWO\n[716 more lines in file. Use offset=2633 to continue.]";
  const hidden = stripTerminalSequences(
    render("read", { path: "/remote/file.ts" }, output, { expanded: false })
      .render(120)
      .join("\n"),
  );
  assert.ok(
    !hidden.includes("PRIVATE_BODY_ONE") &&
      !hidden.includes("PRIVATE_BODY_TWO"),
  );
  assert.ok(hidden.includes("file.ts") && hidden.includes("offset=2633"));
  const shell = stripTerminalSequences(
    render("bash", { command: "pwd" }, "PRIVATE_BODY", { expanded: false })
      .render(120)
      .join("\n"),
  );
  assert.match(shell, /\$ pwd/);
  assert.doesNotMatch(shell, /PRIVATE_BODY/);
});

test("read continuations are metadata, never an anonymous dump or duplicate body line", () => {
  const { render } = setup();
  const continuation = "[716 more lines in file. Use offset=2633 to continue.]";
  const source = `const example = "Use offset=2633 to continue.";\n\n${continuation}\n`;
  const row = render(
    "read",
    { path: "/remote/file.unknown", offset: 12, limit: 2 },
    source,
    { expanded: true },
  );
  const text = stripTerminalSequences(row.render(120).join("\n"));
  assert.equal(text.split(continuation).length - 1, 1);
  assert.ok(text.includes('const example = "Use offset=2633 to continue.";'));
  assert.ok(
    text.indexOf("/remote/file.unknown") < text.indexOf("const example"),
  );
  assert.ok(text.includes("12–13"));
  const sourceMatch = `source:264: const trailer = "${continuation}";`;
  assert.deepEqual(
    outputMetadata({ content: [{ type: "text", text: sourceMatch }] }, true)
      .notices,
    [],
  );
});

test("individual previews and failure previews are bounded, expansion preserves captured output", () => {
  const { render } = setup("individual");
  const source = Array.from(
    { length: 20 },
    (_, index) => `CAPTURED_LINE_${String(index).padStart(2, "0")}`,
  ).join("\n");
  for (const error of [false, true]) {
    const collapsed = stripTerminalSequences(
      render("bash", { command: "printf output" }, source, {
        isError: error,
        expanded: false,
      })
        .render(120)
        .join("\n"),
    );
    assert.ok(
      collapsed.includes("CAPTURED_LINE_00") &&
        collapsed.includes("CAPTURED_LINE_05"),
    );
    assert.ok(
      !collapsed.includes("CAPTURED_LINE_06") &&
        !collapsed.includes("CAPTURED_LINE_19"),
    );
    const expanded = stripTerminalSequences(
      render("bash", { command: "printf output" }, source, {
        isError: error,
        expanded: true,
      })
        .render(120)
        .join("\n"),
    );
    for (let index = 0; index < 20; index++)
      assert.ok(
        expanded.includes(`CAPTURED_LINE_${String(index).padStart(2, "0")}`),
      );
  }
});

test("tool truncation remains distinct from a bounded preview with its recovery path", () => {
  const { render } = setup("individual");
  const full = Array.from({ length: 30 }, (_, index) => `LINE_${index}`).join(
    "\n",
  );
  const truncation = truncateHead(full, { maxLines: 12 });
  const details = { truncation, fullOutputPath: "/remote/recover.log" };
  const collapsed = stripTerminalSequences(
    render("bash", {}, truncation.content, { details, expanded: false })
      .render(120)
      .join("\n"),
  );
  assert.ok(!collapsed.includes("LINE_11"));
  assert.ok(
    collapsed.includes("12/30") && collapsed.includes("/remote/recover.log"),
  );
  const expanded = stripTerminalSequences(
    render("bash", {}, truncation.content, { details, expanded: true })
      .render(120)
      .join("\n"),
  );
  assert.ok(expanded.includes("LINE_11") && !expanded.includes("LINE_12"));
  assert.ok(
    expanded.includes("12/30") && expanded.includes("/remote/recover.log"),
  );
});

test("colored code, wide glyphs and wrapped gutters preserve source within the terminal width", () => {
  initTheme("dark", false);
  const { render } = setup("individual", 16);
  const source = 'const greeting = "界界界";\n    return greeting;';
  for (const name of ["read", "write"]) {
    const row = render(
      name,
      { path: "/remote/example.ts", content: source },
      source,
    );
    for (const width of [1, 2, 12, 40, 100]) {
      assert.ok(row.render(width).every((line) => visibleWidth(line) <= width));
    }
    const text = stripTerminalSequences(row.render(100).join("\n"));
    assert.ok(text.includes('const greeting = "界界界";'));
    assert.ok(text.includes("    return greeting;"));
    row.invalidate();
    assert.equal(stripTerminalSequences(row.render(100).join("\n")), text);
  }
});

test("Bash chains keep their branches at every width and when expanded", () => {
  const { render } = setup();
  const command = `p=$(echo a; echo b); echo "quoted;value" | sort; rm "$p"`;
  const row = render("bash", { command }, "output", { expanded: false });
  const text = (width: number) =>
    stripTerminalSequences(row.render(width).join("\n"));
  assert.match(text(40), /3 commands  ✓ done/);
  assert.match(text(40), /├─ p=\$\(echo a; echo b\)/);
  assert.match(text(40), /├─ echo "quoted;value" \| sort/);
  assert.match(text(40), /└─ rm/);
  assert.match(text(372), /3 commands  ✓ done/);
  assert.match(text(372), /└─ rm/);
  assert.match(text(40), /3 commands/);
  for (const isError of [false, true]) {
    const expanded = stripTerminalSequences(
      render("bash", { command, timeout: 10 }, "recorded output", {
        expanded: true,
        isError,
      })
        .render(120)
        .join("\n"),
    );
    assert.match(expanded, /├─ p=\$\(echo a; echo b\)/);
    assert.match(expanded, /└─ rm "\$p"/);
    assert.match(expanded, /timeout=10/);
    assert.match(expanded, /recorded output/);
  }
});

test("a filename brace expansion does not hide a Bash chain", () => {
  const { render } = setup();
  const command =
    "export PATH=/nix/store/3kfmdqn711fqcc2y1qnjssancqf7b36l-nodejs-24.22.2/bin:$PATH; /nix/store/9i8lfjilr10gazmhhhc240l84x5n5r6d-prettier-3.9.10/bin/prettier --write packages/cody-ui/src/tool-rendering/{rows,shell}.ts packages/cody-ui/src/tools.ts packages/cody-ui/test/tools.test.ts; node --test packages/cody-ui/test/*.test.ts |tail -8; node_modules/.bin/tsc --noEmit | grep '^packages'";
  const text = stripTerminalSequences(
    render("bash", { command }, "", { expanded: false }).render(160).join("\n"),
  );
  assert.match(text, /4 commands  ✓ done/);
  assert.match(text, /├─ .*prettier .*\{rows,shell\}\.ts/);
  assert.match(text, /└─ node_modules\/\.bin\/tsc --noEmit \| grep/);
});

test("collapsed shell calls show each command once before and after completion", () => {
  initTheme("dark", false);
  const { resolve, groups } = setup();
  const commands = [
    { name: "bash", id: "first", arguments: { command: "pwd" } },
    {
      name: "powershell",
      id: "second",
      arguments: { command: `Write-Output '${"x".repeat(120)}'\nGet-Date` },
    },
  ];
  groups.observeMessage({
    role: "assistant",
    api: "openai-responses",
    provider: "test",
    model: "test",
    stopReason: "toolUse",
    timestamp: 0,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    content: commands.map((call) => ({ type: "toolCall", ...call })),
  });
  for (const call of commands) {
    const row = new ToolExecutionComponent(
      call.name,
      call.id,
      call.arguments,
      {},
      resolve(call.name),
      { requestRender() {} } as TUI,
      "/remote",
    );
    const verifyCommand = () => {
      const text = stripTerminalSequences(row.render(60).join("\n"));
      assert.equal(text.split("$ ").length - 1, 1);
      assert.ok(text.includes(call.name === "bash" ? "pwd" : "Get-Date"));
      assert.ok(!text.includes("HIDDEN_OUTPUT"));
    };
    verifyCommand();
    groups.start(call.id);
    row.markExecutionStarted();
    assert.match(
      stripTerminalSequences(row.render(60).join("\n")),
      /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] running/,
    );
    const result = {
      content: [{ type: "text" as const, text: "HIDDEN_OUTPUT" }],
      isError: false,
    };
    groups.recordFinalResult(call.id, result, { isError: false });
    row.updateResult({ ...result, durationMs: 1234 });
    verifyCommand();
    const finished = stripTerminalSequences(row.render(120).join("\n"));
    assert.match(finished, /✓ done · 1\.2s/);
    assert.doesNotMatch(finished, /running/);
  }
});

test("native individual rows show the target once when a result has a warning", () => {
  initTheme("dark", false);
  const { resolve } = setup("individual");
  const row = new ToolExecutionComponent(
    "read",
    "warning-call",
    { path: "/remote/fixture.ts" },
    { showImages: false },
    resolve("read"),
    { requestRender() {} } as TUI,
    "/remote",
  );
  row.updateResult({
    content: [
      {
        type: "text",
        text: "RECORDED_SOURCE\n\n[7 more lines in file. Use offset=2 to continue.]",
      },
    ],
    isError: false,
  });
  for (const expanded of [false, true]) {
    row.setExpanded(expanded);
    const text = stripTerminalSequences(row.render(120).join("\n"));
    assert.equal(text.split("fixture.ts").length - 1, 1);
    assert.ok(text.includes("RECORDED_SOURCE") && text.includes("offset=2"));
  }
});

test("standalone code rendering follows its injected theme independently of global theme changes", () => {
  const { render } = setup("individual");
  const source = 'const token = "RECORDED_CODE";';
  try {
    initTheme("dark", false);
    const darkGlobal = render(
      "read",
      { path: "/remote/example.ts" },
      source,
    ).render(120);
    initTheme("light", false);
    const lightGlobal = render(
      "read",
      { path: "/remote/example.ts" },
      source,
    ).render(120);
    assert.deepEqual(lightGlobal, darkGlobal);
    assert.ok(stripTerminalSequences(lightGlobal.join("\n")).includes(source));
  } finally {
    initTheme("dark", false);
  }
});
