import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SessionManager,
  type SessionEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { Groups } from "../src/groups.ts";

type Message = SessionMessageEntry["message"];
type Assistant = Extract<Message, { role: "assistant" }>;
const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
function assistant(content: Assistant["content"]): Assistant {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "fixture",
    model: "fixture",
    usage,
    stopReason: "toolUse",
    timestamp: 1,
  };
}
const call = (id: string, name = "read") => ({
  type: "toolCall" as const,
  id,
  name,
  arguments: { path: id },
});
const result = {
  content: [{ type: "text" as const, text: "available output" }],
};
function entries(messages: Message[]): SessionEntry[] {
  return messages.map((message, index) => ({
    type: "message",
    id: String(index),
    parentId: index ? String(index - 1) : null,
    timestamp: new Date(0).toISOString(),
    message,
  }));
}

test("parallel completions retain transcript order and independent error/active states", () => {
  const groups = new Groups(() => true, true);
  groups.observeMessage(
    assistant([call("a"), call("b", "bash"), call("c", "ls")]),
  );
  groups.start("a");
  groups.start("b");
  groups.start("c");
  groups.recordPartialResult("a", result);
  groups.recordFinalResult("c", result, { isError: false });
  groups.recordFinalResult("b", result, { isError: true });
  const rows = groups.members.get("a")!.group;
  assert.deepEqual(
    rows.map((row) => row.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    rows.map((row) => row.status),
    ["running", "error", "success"],
  );
  groups.settle();
  assert.equal(rows[0]!.status, "incomplete");
  assert.equal(rows[1]!.result, result);
  groups.start("parent/1");
  groups.recordFinalResult("parent/1", result, { isError: false });
  assert.deepEqual([...groups.members.keys()], ["a", "b", "c"]);
});

test("prose, unsupported calls, edits, writes and user messages split groups across streaming updates", () => {
  const groups = new Groups((name) => name !== "grep", true);
  const blocks = [
    call("a"),
    { type: "text" as const, text: "explanation" },
    call("b"),
    call("x", "custom"),
    call("c"),
    call("e", "edit"),
    call("d"),
    call("w", "write"),
    call("f"),
    call("g", "grep"),
    call("h"),
  ];
  for (let i = 1; i <= blocks.length; i++)
    groups.observeMessage(assistant(blocks.slice(0, i)));
  groups.observeMessage(assistant(blocks));
  groups.beginMessage();
  groups.observeMessage(assistant([call("i")]));
  assert.deepEqual(
    groups.members.get("h")!.group.map((row) => row.id),
    ["h", "i"],
  );
  assert.equal(groups.members.get("a")!.group.length, 1);
  assert.equal(groups.members.get("b")!.group.length, 1);
  assert.equal(groups.members.get("c")!.group.length, 1);
  assert.equal(groups.members.get("d")!.group.length, 1);
  assert.equal(groups.members.get("f")!.group.length, 1);
  groups.observeMessage({ role: "user", content: "next", timestamp: 2 });
  groups.beginMessage();
  groups.observeMessage(assistant([call("j")]));
  assert.deepEqual(
    groups.members.get("j")!.group.map((row) => row.id),
    ["j"],
  );
});

test("history reconstruction never invents success or timings and replaces stale branches", () => {
  const groups = new Groups(() => true, true);
  groups.rebuildFromBranch(
    entries([
      assistant([call("a"), call("b"), call("c")]),
      {
        role: "toolResult",
        toolCallId: "c",
        toolName: "read",
        ...result,
        isError: true,
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "b",
        toolName: "read",
        ...result,
        isError: false,
        timestamp: 3,
      },
    ]),
  );
  assert.deepEqual(
    [...groups.members.values()].map((row) => row.status),
    ["incomplete", "success", "error"],
  );
  assert.deepEqual(
    groups.members.get("a")!.group.map((row) => row.id),
    ["a", "b", "c"],
  );
  groups.rebuildFromBranch(entries([assistant([call("fork")])]));
  assert.deepEqual([...groups.members.keys()], ["fork"]);
  assert.equal(groups.members.get("fork")!.status, "incomplete");
});

test("individual mode and renderer exclusion preserve boundaries", () => {
  const individual = new Groups(() => true, false);
  individual.observeMessage(assistant([call("a"), call("b")]));
  assert.notEqual(
    individual.members.get("a")!.group,
    individual.members.get("b")!.group,
  );
  const groups = new Groups(() => true, true);
  groups.observeMessage(assistant([call("a"), call("b", "bash"), call("c")]));
  groups.exclude("bash");
  assert.equal(groups.members.has("b"), false);
  assert.deepEqual(
    groups.members.get("a")!.group.map((row) => row.id),
    ["a"],
  );
  assert.deepEqual(
    groups.members.get("c")!.group.map((row) => row.id),
    ["c"],
  );
});

test("late streamed prose splits existing groups and remains a boundary on subsequent updates", () => {
  const groups = new Groups(() => true, true);
  groups.observeMessage(assistant([call("before")]));
  groups.beginMessage();
  groups.observeMessage(assistant([{ type: "text", text: "" }, call("after")]));
  groups.observeMessage(
    assistant([{ type: "text", text: "late prose" }, call("after")]),
  );
  assert.deepEqual(
    groups.members.get("before")!.group.map((row) => row.id),
    ["before"],
  );
  assert.deepEqual(
    groups.members.get("after")!.group.map((row) => row.id),
    ["after"],
  );
  groups.observeMessage(
    assistant([
      { type: "text", text: "late prose" },
      call("after"),
      { type: "text", text: "boundary" },
    ]),
  );
  groups.observeMessage(
    assistant([
      { type: "text", text: "late prose" },
      call("after"),
      { type: "text", text: "boundary" },
      call("last"),
    ]),
  );
  assert.deepEqual(
    groups.members.get("last")!.group.map((row) => row.id),
    ["last"],
  );
});

test("retained calls start new groups at chronological compaction boundaries", () => {
  const session = SessionManager.inMemory("/remote");
  session.appendMessage({ role: "user", content: "inspect", timestamp: 0 });
  session.appendMessage(assistant([call("summarized")]));
  session.appendMessage({
    role: "toolResult",
    toolCallId: "summarized",
    toolName: "read",
    ...result,
    isError: false,
    timestamp: 2,
  });
  const retained = session.appendMessage(assistant([call("retained")]));
  session.appendMessage({
    role: "toolResult",
    toolCallId: "retained",
    toolName: "read",
    ...result,
    isError: false,
    timestamp: 3,
  });
  session.appendCompaction("summary", retained, 100);
  session.appendMessage(assistant([call("after-compaction")]));
  session.appendMessage({
    role: "toolResult",
    toolCallId: "after-compaction",
    toolName: "read",
    ...result,
    isError: false,
    timestamp: 4,
  });
  const groups = new Groups(() => true, true);
  groups.rebuildFromBranch(session.getBranch());
  assert.deepEqual(
    [...groups.members.keys()],
    ["retained", "after-compaction"],
  );
  assert.deepEqual(
    groups.members.get("retained")!.group.map((member) => member.id),
    ["retained"],
  );
  assert.deepEqual(
    groups.members.get("after-compaction")!.group.map((member) => member.id),
    ["after-compaction"],
  );
  assert.equal(groups.members.get("retained")!.status, "success");
});
