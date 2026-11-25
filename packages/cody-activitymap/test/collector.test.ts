import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { classify, clean, SessionCollector } from "../pi/collector.ts";

function fixture(branch: unknown[] = []) {
  let time = 10000;
  let id = "session-a";
  let title = "Test session";
  let entries = branch;
  const ctx = {
    mode: "tui",
    cwd: "/repo",
    thinkingLevel: "high",
    model: { provider: "test", id: "model" },
    isIdle: () => true,
    getContextUsage: () => ({
      tokens: null,
      contextWindow: 200000,
      percent: null,
    }),
    sessionManager: {
      getBranch: () => entries,
      getSessionId: () => id,
      getSessionName: () => title,
    },
  } as unknown as ExtensionContext;
  const pi = {
    getThinkingLevel: () => "high",
    getCommands: () => [
      {
        name: "skill:review",
        source: "skill",
        sourceInfo: { path: "/skills/review/SKILL.md" },
      },
    ],
  } as unknown as ExtensionAPI;
  const collector = new SessionCollector(() => time);
  collector.setSkills(pi);
  collector.reset(ctx);
  return {
    collector,
    ctx,
    tick: (ms: number) => {
      time += ms;
    },
    branch: (b: unknown[]) => {
      entries = b;
    },
    session: (s: string) => {
      id = s;
    },
    title: (t: string) => {
      title = t;
    },
  };
}

test("classifies tools and registered skills without inferring shell activity", () => {
  const skills = new Set(["/skills/review/SKILL.md"]);
  assert.equal(
    classify("read", { path: "/skills/review/SKILL.md" }, "/repo", skills),
    5,
  );
  assert.equal(
    classify("read", { path: "unregistered/SKILL.md" }, "/repo", skills),
    2,
  );
  assert.equal(
    classify("bash", { command: "curl https://example.com" }, "/repo", skills),
    3,
  );
  assert.equal(classify("web_search", {}, "/repo", skills), 4);
  for (const name of ["browser", "delegate", "hook", "mcp__unknown__fetch"])
    assert.equal(classify(name, {}, "/repo", skills), 7);
});

test("parallel/nested calls retain independent IDs, outcomes and reported durations", () => {
  const { collector: c, tick } = fixture();
  c.toolStart("parent", "custom", {});
  c.toolStart("a", "bash", { command: "private command" }, "parent");
  c.toolStart("b", "read", { path: "/private/source" }, "parent");
  tick(100);
  c.toolEnd("a", "bash", true, 73, "parent");
  const s = c.snapshot();
  assert.equal(s.events.filter((e) => e.end === null).length, 2);
  assert.equal(s.events[1]?.parent, s.events[0]?.id);
  assert.equal(s.events[2]?.parent, s.events[0]?.id);
  assert.equal(s.events[1]?.outcome, "error");
  assert.equal(s.events[1]?.durationMs, 73);
  c.toolEnd("b", "read", false, 0);
  assert.equal(c.snapshot().events[2]?.durationMs, 0);
  c.toolEnd("parent", "custom", false);
  assert.equal(c.snapshot().events[0]?.durationMs, null);
});

test("request fallback, retries, waits, compaction and final settlement stay factual", () => {
  const { collector: c, tick } = fixture();
  c.agentStart();
  c.provider();
  tick(10);
  c.provider();
  assert.equal(c.snapshot().events[0]?.outcome, "unknown");
  c.messageStart({ role: "assistant" });
  assert.equal(c.snapshot().counts[1], 2);
  c.wait(true);
  assert.equal(c.snapshot().state, "WAITING FOR YOU");
  c.wait(false);
  c.compact(true);
  assert.equal(c.snapshot().state, "COMPACTING");
  c.compact(false, "error");
  c.settle(true);
  assert.equal(
    c
      .snapshot()
      .events.find((e) => e.label === "Provider request" && e.end === null),
    undefined,
  );
  assert.equal(c.snapshot().events[1]?.outcome, "cancelled");
  c.messageStart({ role: "assistant" });
  assert.equal(c.snapshot().events.at(-1)?.label, "Assistant response");
  c.messageEnd({ role: "assistant", stopReason: "error" });
  assert.equal(c.snapshot().state, "ERROR");
});

test("active-branch reconstruction preserves public nested records and unknown history timing", () => {
  const {
    collector: c,
    ctx,
    branch,
    session,
  } = fixture([
    { id: "u", type: "message", message: { role: "user", content: "SECRET" } },
    {
      id: "a",
      type: "message",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        durationMs: 30,
        content: [
          {
            type: "toolCall",
            id: "t",
            name: "read",
            arguments: { path: "/skills/review/SKILL.md" },
          },
        ],
      },
    },
    {
      id: "t",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "t",
        toolName: "read",
        isError: false,
        content: "SECRET",
        nestedCalls: {
          calls: [{ id: "t/1", name: "bash", status: "error", durationMs: 25 }],
          complete: true,
        },
      },
    },
  ]);
  const s = c.snapshot();
  assert.equal(s.counts[5], 1);
  assert.equal(s.counts[3], 1);
  assert.ok(s.events.every((e) => e.historical && e.end === 0));
  assert.equal(s.events[1]?.durationMs, 30);
  assert.equal(s.events[2]?.durationMs, null);
  assert.equal(s.events[3]?.durationMs, 25);
  assert.equal(s.events[3]?.outcome, "error");
  assert.equal(s.events[3]?.parent, s.events[2]?.id);
  session("fork-b");
  branch([
    {
      id: "other",
      type: "message",
      message: { role: "user", content: "OTHER SECRET" },
    },
  ]);
  c.reset(ctx);
  const fork = c.snapshot();
  assert.equal(fork.id, "fork-b");
  assert.equal(fork.events.length, 1);
  assert.equal(fork.counts[5], 0);
});

test("usage totals use recorded active branch messages, not nested rolled-up usage twice", () => {
  const usage = {
    input: 100,
    output: 10,
    cacheRead: 20,
    cacheWrite: 0,
    cost: { total: 0.25 },
  };
  const { collector: c } = fixture([
    { id: "a", type: "message", message: { role: "assistant", usage } },
    {
      id: "b",
      type: "message",
      message: {
        role: "toolResult",
        usage,
        nestedCalls: { calls: [{ usage: { input: 99999 } }] },
      },
    },
  ]);
  assert.deepEqual(c.snapshot().usage, {
    input: 200,
    output: 20,
    cacheRead: 40,
    cacheWrite: 0,
    cost: 0.5,
  });
  assert.equal(fixture().collector.snapshot().usage.cost, null);
  assert.equal(c.snapshot().contextTokens, null);
  assert.equal(c.snapshot().contextPercent, null);
});

test("snapshots exclude prompts, arguments, output, command lines, file paths and URL secrets", () => {
  const { collector: c, title } = fixture();
  const secret = "PRIVACY_SENTINEL";
  c.messageStart({ role: "user", content: secret });
  c.toolStart("a", "bash", { command: secret });
  c.toolEnd("a", "bash", false, 1);
  c.toolStart("b", "web_fetch", {
    url: `https://user:${secret}@example.com/${secret}`,
  });
  c.toolStart("c", "read", { path: `/${secret}/file` });
  c.messageEnd({ role: "toolResult", content: secret });
  const snap = c.snapshot();
  assert.ok(!JSON.stringify(snap).includes(secret));
  assert.ok(!JSON.stringify(snap).includes("/skills/"));
  title("title\x1b[2J\x1b]0;evil\x07\u202etext");
  assert.ok(!/[\x1b\u202e]/u.test(c.snapshot().title));
  assert.equal(clean("\x1b[31mread\x1b[0m"), "read");
});

test("retention bounds completed and unfinished calls and snapshots are independent", () => {
  const { collector: c } = fixture();
  for (let i = 0; i < 1000; i++) {
    c.toolStart(`done-${i}`, "read", {});
    c.toolEnd(`done-${i}`, "read", false);
  }
  assert.equal(c.snapshot().events.length, 128);
  assert.equal(c.snapshot().counts[2], 1000);
  for (let i = 0; i < 300; i++) c.toolStart(`running-${i}`, "bash", {});
  assert.equal(c.snapshot().events.filter((e) => e.end === null).length, 256);
  assert.equal(c.snapshot().events.length, 384);
  const s = c.snapshot();
  s.events[0]!.label = "tampered";
  s.counts[0] = 999;
  assert.notEqual(c.snapshot().events[0]?.label, "tampered");
  assert.notEqual(c.snapshot().counts[0], 999);
  c.shutdown();
  assert.equal(c.snapshot().state, "CLOSED");
  assert.ok(c.snapshot().events.every((e) => e.end !== null));
});
