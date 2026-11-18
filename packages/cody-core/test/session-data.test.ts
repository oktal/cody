import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { collectSessionData, type SessionDataSource } from "cody-core";

function usage(input: number): Usage {
  return {
    input,
    output: 2,
    cacheRead: 3,
    cacheWrite: 5,
    totalTokens: input + 10,
    cost: {
      input: 0.25,
      output: 0.25,
      cacheRead: 0.25,
      cacheWrite: 0.25,
      total: 1,
    },
  };
}

function assistant(input: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "answer" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "test",
    usage: usage(input),
    stopReason: "stop",
    timestamp: 1,
  };
}

function context(manager: SessionManager): SessionDataSource {
  return {
    cwd: "/project/subdir",
    sessionManager: manager,
    model: undefined,
    getContextUsage: () => undefined,
  };
}

test("counts every recorded usage source across branches while selecting active response usage", () => {
  const manager = SessionManager.inMemory("/project");
  const first = manager.appendMessage(assistant(10));
  manager.appendMessage(assistant(20));
  manager.branch(first);
  manager.appendMessage(assistant(30));
  manager.appendUsage("cache_warm", "anthropic", "test", usage(40));
  manager.appendCompaction("summary", first, 1000, undefined, false, usage(50));
  manager.branchWithSummary(
    first,
    "branch summary",
    undefined,
    false,
    usage(60),
  );
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "test",
    content: [],
    isError: false,
    timestamp: 2,
    usage: usage(70),
  });
  const data = collectSessionData(context(manager), "high", "main");
  assert.equal(data.cost.total_cost_usd, 7);
  assert.equal(data.context_window.total_input_tokens, 280 + 7 * 8);
  assert.equal(data.context_window.total_output_tokens, 14);
  assert.deepEqual(data.context_window.current_usage, {
    input_tokens: 10,
    output_tokens: 2,
    cache_creation_input_tokens: 5,
    cache_read_input_tokens: 3,
  });
  assert.equal(data.context_window.used_percentage, null);
  assert.equal(data.context_window.remaining_percentage, null);
});

test("keeps unknown measurements distinct from zero and snapshots independent", () => {
  const manager = SessionManager.inMemory("/project");
  const ctx = context(manager);
  const empty = collectSessionData(ctx, "off", null);
  assert.equal(empty.context_window.current_usage, null);
  assert.equal(empty.context_window.context_window_size, null);
  assert.equal(empty.thinking.enabled, false);
  assert.equal("model" in empty, false);
  assert.equal("session_name" in empty, false);
  assert.equal("transcript_path" in empty, false);
  manager.appendSessionInfo("Named");
  manager.appendMessage(assistant(4));
  ctx.getContextUsage = () => ({
    tokens: 0,
    contextWindow: 200000,
    percent: 0,
  });
  const next = collectSessionData(ctx, "max", "detached");
  assert.equal(next.context_window.used_percentage, 0);
  assert.equal(next.context_window.remaining_percentage, 100);
  assert.equal(next.session_name, "Named");
  assert.equal(next.workspace.current_dir, "/project/subdir");
  assert.equal(next.workspace.project_dir, "/project");
  assert.equal(next.workspace.git_branch, "detached");
  assert.equal(next.effort.level, "max");
  assert.equal(empty.context_window.total_input_tokens, 0);
  assert.equal(empty.context_window.current_usage, null);
});
