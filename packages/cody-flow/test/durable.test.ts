import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import assert from "node:assert/strict";
import test from "node:test";
import { defineDurableTask } from "#runtime/durable";

test("durable phase records its attempt before executing and never repeats an unknown outcome", async () => {
  const checkpoint = { phase: "run", attempted: true };
  const states: unknown[] = [];
  let calls = 0;
  const task = defineDurableTask("counter", async ([input]) => {
    calls++;
    assert.deepEqual(states, [{ status: "running", checkpoint }]);
    return input!;
  });
  const run = task.definition.phases.run;
  const invoke = (attempted: boolean) => {
    const call = {
      id: "task-1",
      input: [17],
      state: { status: "running", checkpoint: { phase: "run", attempted } },
    } as unknown as Parameters<typeof run>[0];
    const runtime: Pick<Parameters<typeof run>[1], "commit"> = {
      async commit(change) {
        // This phase only returns task state; it never uses the transaction.
        states.push(await change(undefined!, call));
      },
    };
    return run(call, runtime as Parameters<typeof run>[1], BACKGROUND_CONTEXT);
  };
  await invoke(false);
  assert.equal(calls, 1);
  assert.deepEqual(states[1], {
    status: "terminal",
    outcome: { status: "completed", result: 17 },
  });

  states.length = 0;
  await invoke(true);
  assert.equal(calls, 1);
  assert.deepEqual(states, [
    {
      status: "sleeping",
      checkpoint,
      signals: [{ signal: "flow.task.interrupted", key: "task-1" }],
    },
  ]);
});
