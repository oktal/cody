import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AssistantMessageComponent,
  UserMessageComponent,
  Theme,
  initTheme,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { registerTranscriptMessageStyling } from "../src/transcript.ts";

initTheme("dark", false);
const theme = new Theme(
  {
    accent: "#ffaa66",
    muted: "#999999",
    text: "#ffffff",
    thinkingXhigh: "#ffffff",
  } as ConstructorParameters<typeof Theme>[0],
  { selectedBg: "#111111" } as ConstructorParameters<typeof Theme>[1],
  "truecolor",
);
const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
type Message = Parameters<AssistantMessageComponent["updateContent"]>[0];
function assistant(content: Message["content"]): Message {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "fixture",
    model: "fixture",
    usage,
    stopReason: "stop",
    timestamp: 1,
  };
}
function lifecycle() {
  const handlers = new Map<
    string,
    (event: unknown, ctx: ExtensionContext) => void
  >();
  const warnings: string[] = [];
  const context = {
    mode: "tui",
    ui: {
      theme,
      notify(message: string) {
        warnings.push(message);
      },
    },
  } as unknown as ExtensionContext;
  registerTranscriptMessageStyling({
    on(name: string, handler: (event: unknown, ctx: ExtensionContext) => void) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as ExtensionAPI);
  return {
    warnings,
    start(mode: ExtensionContext["mode"] = "tui") {
      handlers.get("session_start")!(
        { reason: "startup" },
        { ...context, mode },
      );
    },
    stop() {
      handlers.get("session_shutdown")!({ reason: "reload" }, context);
    },
  };
}

test("compact prompts preserve native Markdown, wrapping and shell integration zones", () => {
  const text =
    "# Heading 界\n\n```ts\nconst value = 1;\n```\n\n1. first\n2. second";
  const user = new UserMessageComponent(text);
  const expected = user.render(38).slice(1, -1).map(stripTerminalSequences);
  const hooks = lifecycle();
  try {
    hooks.start();
    const styled = user.render(40);
    const plain = styled.map(stripTerminalSequences);
    assert.ok(plain[0]!.startsWith("❯ "));
    assert.deepEqual(
      plain.map((line) => line.slice(2)),
      expected,
    );
    const raw = styled.join("\n");
    assert.equal(raw.split("\x1b]133;A\x07").length - 1, 1);
    assert.equal(raw.split("\x1b]133;B\x07\x1b]133;C\x07").length - 1, 1);
    for (const width of [8, 16, 40, 100]) {
      for (const line of user.render(width))
        assert.ok(visibleWidth(line) <= width);
    }
    assert.deepEqual(hooks.warnings, []);
  } finally {
    hooks.stop();
  }
});

test("existing and streaming assistant text receives one marker without changing thinking, errors or messages", () => {
  const message = assistant([
    { type: "thinking", thinking: "PRIVATE_THINKING_FIXTURE" },
    { type: "text", text: "```ts\nconst answer = 42;\n```\n\n- item 界" },
  ]);
  const original = structuredClone(message);
  const component = new AssistantMessageComponent(message);
  const thinking = new AssistantMessageComponent(
    assistant([{ type: "thinking", thinking: "PRIVATE_THINKING_FIXTURE" }]),
  );
  const thinkingLines = new Map(
    [16, 40, 100].map((width) => [
      width,
      thinking
        .render(width)
        .map(stripTerminalSequences)
        .filter((line) => line.trim()),
    ]),
  );
  const hooks = lifecycle();
  try {
    hooks.start();
    for (const width of [16, 40, 100]) {
      const lines = component.render(width).map(stripTerminalSequences);
      assert.equal(lines.filter((line) => line.includes("●")).length, 1);
      const expectedThinking = thinkingLines.get(width)!;
      assert.deepEqual(
        lines.filter((line) => line.trim()).slice(0, expectedThinking.length),
        expectedThinking,
      );
      for (const line of component.render(width))
        assert.ok(visibleWidth(line) <= width);
    }
    component.updateContent(
      assistant([{ type: "text", text: "STREAMING_FIXTURE" }]),
      true,
    );
    component.render(80);
    component.updateContent(
      assistant([{ type: "text", text: "STREAMING_FIXTURE continued" }]),
      true,
    );
    const streamed = component
      .render(80)
      .map(stripTerminalSequences)
      .join("\n");
    assert.equal(streamed.split("●").length - 1, 1);
    assert.ok(streamed.includes("STREAMING_FIXTURE continued"));
    component.updateContent({
      ...assistant([{ type: "text", text: "PARTIAL_FIXTURE" }]),
      stopReason: "aborted",
      errorMessage: "ABORT_FIXTURE",
    });
    const aborted = component.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(aborted.includes("PARTIAL_FIXTURE"));
    assert.ok(aborted.includes("ABORT_FIXTURE"));
    assert.deepEqual(message, original);
    assert.deepEqual(hooks.warnings, []);
  } finally {
    hooks.stop();
  }
});

test("reload and non-TUI modes restore native rendering without stacking transcript markers", () => {
  const user = new UserMessageComponent("RELOAD_FIXTURE");
  const reply = new AssistantMessageComponent(
    assistant([{ type: "text", text: "REPLY_FIXTURE" }]),
  );
  const nativeUser = user.render(60);
  const nativeReply = reply.render(60);
  const hooks = lifecycle();
  try {
    for (const mode of ["rpc", "json", "print"] as const) {
      hooks.start(mode);
      assert.deepEqual(user.render(60), nativeUser);
      assert.deepEqual(reply.render(60), nativeReply);
    }
    for (let reload = 0; reload < 3; reload++) {
      hooks.start();
      assert.equal(
        user.render(60).map(stripTerminalSequences).join("\n").split("❯")
          .length - 1,
        1,
      );
      assert.equal(
        reply.render(60).map(stripTerminalSequences).join("\n").split("●")
          .length - 1,
        1,
      );
      hooks.stop();
      assert.deepEqual(user.render(60), nativeUser);
      assert.deepEqual(reply.render(60), nativeReply);
    }
  } finally {
    hooks.stop();
  }
});

test("an empty native prompt does not disable transcript styling", () => {
  const hooks = lifecycle();
  try {
    hooks.start();
    assert.deepEqual(new UserMessageComponent("").render(60), []);
    assert.match(
      new UserMessageComponent("next")
        .render(60)
        .map(stripTerminalSequences)
        .join(""),
      /❯/,
    );
    assert.deepEqual(hooks.warnings, []);
  } finally {
    hooks.stop();
  }
});

test("changed private slot shapes retain readable native content and warn only once", () => {
  const reply = new AssistantMessageComponent(
    assistant([{ type: "text", text: "FALLBACK_FIXTURE" }]),
  );
  const expected = reply.render(60);
  const hooks = lifecycle();
  try {
    hooks.start();
    assert.ok(
      reply
        .render(60)
        .map(stripTerminalSequences)
        .some((line) => line.includes("●")),
    );
    Reflect.set(reply, "markdownSlots", undefined);
    assert.deepEqual(reply.render(60), expected);
    assert.deepEqual(reply.render(60), expected);
    assert.equal(hooks.warnings.length, 1);
  } finally {
    hooks.stop();
  }
});
