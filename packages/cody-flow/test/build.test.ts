import { MemoryStorage } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowEngine } from "cody-flow/runtime";

function engine() {
  return new WorkflowEngine({
    projectRoot: import.meta.dirname,
    storage: new MemoryStorage(),
  });
}

test("build collects unused calls and nested cases without running their bodies", async () => {
  await using flow = engine();
  const workflow = await flow.load({
    source: `
    import { fn, branch, match, when, workflow } from "cody-flow";
    const choose = fn("choose", branch(() => ({ use: 3 })));
    const twice = fn("twice", (a, b) => a + b);
    const yes = fn("yes", () => true);
    const unused = fn("unused", () => { throw new Error("unused body ran"); });
    export default workflow("scopes", () => {
      unused();
      const output = match(choose(), {
        use: (payload) => when(yes(), () => twice(payload, payload), unused),
      });
      return twice(output, output);
    });`,
  });
  const { graph } = workflow.build();
  const [unused, choice, match, final] = graph.nodes;
  assert.equal(unused?.kind === "task" && unused.name, "unused");
  assert.deepEqual(match?.dependencies, [choice?.id]);
  assert.deepEqual(final?.dependencies, [match?.id]);
  assert.equal(match?.kind, "match");
  const nested = match.cases.use!.nodes[1]!;
  assert.equal(nested.kind, "match");
  const inner = nested.cases.true!.nodes[0]!;
  assert.ok(inner.kind === "task" && final?.kind === "task");
  assert.equal(inner.taskId, final.taskId);
  assert.deepEqual(inner.arguments, [
    { kind: "binding", matchId: match.id },
    { kind: "binding", matchId: match.id },
  ]);
});

test("build rejects references from another build or an escaped case", async () => {
  await using flow = engine();
  const cross = await flow.load({
    source: `
    import { fn, workflow } from "cody-flow";
    const node = fn("node", () => 1);
    let previous;
    export default workflow("cross", () => previous ??= node());`,
  });
  cross.build();
  assert.throws(() => cross.build(), /another workflow build/);
  const escaped = await flow.load({
    source: `
    import { fn, when, workflow } from "cody-flow";
    const yes = fn("yes", () => true);
    export default workflow("escape", () => {
      let escaped;
      when(yes(), () => escaped = yes(), () => false);
      return escaped;
    });`,
  });
  assert.throws(() => escaped.build(), /inside a match case/);
});

test("workflow and case builders must declare calls synchronously", async () => {
  await using flow = engine();
  for (const body of [
    "async () => 1",
    "() => when(node(), async () => 1, () => 0)",
  ]) {
    const workflow = await flow.load({
      source: `
      import { fn, when, workflow } from "cody-flow";
      const node = fn("node", () => true);
      export default workflow("async", ${body});`,
    });
    assert.throws(() => workflow.build(), /synchronous/);
  }
});
