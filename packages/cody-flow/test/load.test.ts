import { MemoryStorage } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { workflow } from "cody-flow";
import { prepare, WorkflowEngine, WorkflowRepository } from "cody-flow/runtime";

test("workflow returns a frozen declaration with the original builder", () => {
  const builder = (n: number) => n * 2;
  const spec = workflow("double", builder);
  assert.ok(Object.isFrozen(spec));
  assert.deepEqual(spec, { name: "double", builder });
});

test("load recognizes the same authoring API in named and inline source", async () => {
  const projectRoot = import.meta.dirname;
  await using engine = new WorkflowEngine({
    projectRoot,
    repository: new WorkflowRepository([join(projectRoot, "fixtures")]),
    storage: new MemoryStorage(),
  });
  const named = await engine.load({ name: "greeting" });
  const saved = named.build("Ada");
  const inline = await engine.load({ source: saved.module.source });
  const draft = inline.build("Ada");
  assert.deepEqual(draft.graph, saved.graph);
  assert.equal(
    saved.module.filename,
    join(projectRoot, "fixtures/greeting.ts"),
  );
  assert.equal(
    draft.module.filename,
    join(projectRoot, "__cody_inline_workflow__.ts"),
  );
  assert.deepEqual(named.build("Ada").module, saved.module);
});

test("load validates the declaration by shape rather than factory identity", async () => {
  await using engine = new WorkflowEngine({
    projectRoot: import.meta.dirname,
    storage: new MemoryStorage(),
  });
  const loaded = await engine.load({
    source: `export default { name: "double", builder: (n: number) => n * 2 }`,
  });
  assert.equal(loaded.name, "double");
  assert.deepEqual(loaded.build(3).graph.output, { kind: "literal", value: 6 });
  for (const invalid of [
    "null",
    `{ name: "fake", build() {} }`,
    `{ name: 42, builder() {} }`,
    `{ name: "fake", builder: 42 }`,
  ]) {
    await assert.rejects(
      engine.load({ source: `export default ${invalid}` }),
      /default-export a workflow/,
    );
  }
});

test("builds are fresh after entry evaluation; preparation does not call the builder", async () => {
  await using engine = new WorkflowEngine({
    projectRoot: import.meta.dirname,
    storage: new MemoryStorage(),
  });
  const source = `
    import { workflow } from "cody-flow";
    let builds = 0;
    export default workflow("counter", () => ++builds);
  `;
  const first = await engine.load({ source });
  const displayed = first.build();
  assert.equal(prepare(displayed).logical, displayed);
  assert.deepEqual(first.build().graph.output, { kind: "literal", value: 2 });
  const second = await engine.load({ source });
  assert.deepEqual(second.build().graph.output, displayed.graph.output);
});
