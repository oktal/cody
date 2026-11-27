import assert from "node:assert/strict";
import { test } from "node:test";
import { task, workflow } from "cody-flow";

test("building records all task calls and their data dependencies without executing them", () => {
  let calls = 0;
  const trim = task("trim", (text: string) => {
    calls++;
    return text.trim();
  });
  const join = task("join", (a: string, b: string) => a + b);
  const flow = workflow("example", (text: string) => {
    const first = trim(text);
    trim(text); // A separate call, even though its result is unused.
    return join(first, first);
  });

  const { graph } = flow.build(" hello ");
  assert.equal(calls, 0);
  assert.equal(graph.nodes.length, 3);
  const [first, unused, joined] = graph.nodes;
  assert.ok(first && unused && joined);
  assert.notEqual(first.id, unused.id);
  assert.equal(first.taskId, unused.taskId);
  assert.deepEqual(first.arguments, [{ kind: "literal", value: " hello " }]);
  assert.deepEqual(unused.dependencies, []);
  const input = { kind: "reference", nodeId: first.id };
  assert.deepEqual(joined.arguments, [input, input]);
  assert.deepEqual(joined.dependencies, [first.id]);
  assert.deepEqual(graph.output, { kind: "reference", nodeId: joined.id });
});

test("references cannot cross workflow builds", () => {
  const trim = task("trim", (text: string) => text.trim());
  const first = workflow("first", () => trim("hello")).build();
  const second = workflow("second", () => trim(first.output));
  assert.throws(() => second.build(), /another workflow build/);
});

test("async builders are rejected at runtime", () => {
  // @ts-expect-error JavaScript callers can bypass the synchronous builder type.
  const flow = workflow("async", async () => "hello");
  assert.throws(() => flow.build(), /must be synchronous/);
});

test("task calls require an active build, including after a builder fails", () => {
  const count = task("count", () => 1);
  const broken = workflow("broken", () => {
    count();
    throw new Error("failed to build");
  });
  assert.throws(() => broken.build(), /failed to build/);
  assert.throws(() => count(), /require a workflow build/);
});
