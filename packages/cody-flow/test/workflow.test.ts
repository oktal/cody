import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  prepare,
  WorkflowEngine,
  WorkflowRepository,
  type RunEvent,
} from "cody-flow/runtime";

test("agent output is a typed dependency; planning never renders the prompt", async () => {
  await using engine = new WorkflowEngine({
    projectRoot: fileURLToPath(new URL("../", import.meta.url)),
    storage: new MemoryStorage(),
    repository: new WorkflowRepository([
      fileURLToPath(new URL("fixtures", import.meta.url)),
    ]),
  });
  const workflow = await engine.load({ name: "review" });
  const { graph } = workflow.build(["change"]);
  const [review, decision] = graph.nodes;
  assert.equal(review?.kind, "task");
  assert.deepEqual(review.kind === "task" && review.arguments, [
    { kind: "literal", value: ["change"] },
  ]);
  assert.deepEqual(decision?.dependencies, [review?.id]);
  assert.throws(() => workflow.build([Infinity]), /JSON/);
});

test(
  "smoke: load, build, prepare, and execute a workflow",
  { timeout: 10000 },
  async () => {
    const storage = new MemoryStorage();
    await using engine = new WorkflowEngine({
      projectRoot: fileURLToPath(new URL("../", import.meta.url)),
      storage,
      repository: new WorkflowRepository([
        fileURLToPath(new URL("fixtures", import.meta.url)),
      ]),
    });

    const workflow = await engine.load({ name: "greeting" });
    const logicalPlan = workflow.build("Ada");
    const physicalPlan = prepare(logicalPlan);

    const taskSnapshots: {
      event: Extract<RunEvent, { kind: "task.started" | "task.completed" }>;
      tasks: ReturnType<MemoryStorage["scanTasks"]>;
    }[] = [];
    assert.equal(
      await engine.run(physicalPlan, {
        onEvent(event) {
          if (
            event.kind === "task.started" ||
            event.kind === "task.completed"
          ) {
            taskSnapshots.push({
              event,
              tasks: storage.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT),
            });
          }
        },
      }),
      "Hello, Ada!",
    );

    const tasks = await storage.scanTasks(
      {},
      100,
      undefined,
      BACKGROUND_CONTEXT,
    );
    assert.equal(tasks.items.length, 3);
    for (const task of tasks.items) {
      assert.equal(task.state.outcome?.status, "completed");
      assert.equal(task.owner, undefined);
    }

    const entries = await storage.scanEntries(
      { conversationId: tasks.items[0]!.conversationId },
      100,
      undefined,
      BACKGROUND_CONTEXT,
    );
    assert.equal(taskSnapshots.length, 6);
    for (const { event, tasks } of taskSnapshots) {
      const created = entries.items.find(
        (entry) =>
          entry.kind === "flow.task.created" &&
          (entry.data as { nodeId: string }).nodeId === event.nodeId,
      );
      assert.ok(created);
      const { taskId } = created.data as { taskId: number };
      const task = (await tasks).items.find((task) => task.id === taskId);
      assert.ok(task, `expected a saved task before ${event.kind}`);
      if (event.kind === "task.completed") {
        assert.equal(task.state.outcome?.status, "completed");
      }
    }
    const started = entries.items.find(
      (entry) => entry.kind === "flow.run.started",
    );
    assert.partialDeepStrictEqual(started?.data, {
      name: "greeting",
      inputs: ["Ada"],
      graph: logicalPlan.graph,
    });
    const completed = entries.items.find(
      (entry) => entry.kind === "flow.run.completed",
    );
    assert.partialDeepStrictEqual(completed?.data, { output: "Hello, Ada!" });
  },
);
