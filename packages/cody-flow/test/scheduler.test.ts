import assert from "node:assert/strict";
import test from "node:test";
import { fn, when } from "cody-flow";
import { runBuild } from "#graph/build";
import { prepare } from "#runtime/prepare";
import { schedule } from "#runtime/scheduler";
import type { Value } from "cody-flow";

const flag = fn("flag", () => true);
const side = fn("independent", () => 1);
const finish = fn("finish", (n: number) => n + 1);
const unused = fn("skipped", () => -1);

function pendingResult() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test(
  "independent roots start together and a nested match waits for its selected output",
  { timeout: 5000 },
  async () => {
    const { graph, tasks } = runBuild(() => {
      const condition = flag();
      const independent = side();
      const result = when(
        condition,
        () => when(flag(), () => finish(independent), unused),
        unused,
      );
      return finish(result);
    });
    const plan = prepare({
      graph,
      tasks,
      name: "nested",
      inputs: [],
      module: { source: "", filename: "" },
    });
    const [condition, independent, outer] = graph.nodes;
    assert.equal(outer?.kind, "match");
    const inner = outer.cases.true!.nodes[1]!;
    assert.equal(inner.kind, "match");
    const roots = new Map([
      [condition!.id, pendingResult()],
      [independent!.id, pendingResult()],
    ]);
    const started: string[] = [];
    const skipped: [string, string][] = [];
    const result = schedule(plan, new AbortController().signal, {
      async execute(node, inputs) {
        started.push(node.name);
        if (roots.has(node.id)) return roots.get(node.id)!.promise;
        if (node.name === "flag") return true;
        assert.equal(node.name, "finish");
        return Number(inputs[0]) + 1;
      },
      async decide(_node, choice) {
        if (typeof choice === "string") throw new Error(choice);
        return choice;
      },
      skipped(match, name) {
        skipped.push([match, name]);
      },
      async cancel() {},
    });
    assert.deepEqual(started, ["flag", "independent"]);
    roots.get(condition!.id)!.resolve(true);
    roots.get(independent!.id)!.resolve(40);
    assert.equal(await result, 42);
    assert.deepEqual(started, [
      "flag",
      "independent",
      "flag",
      "finish",
      "finish",
    ]);
    assert.deepEqual(skipped, [
      [outer.id, "false"],
      [inner.id, "false"],
    ]);
  },
);
