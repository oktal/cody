# cody-flow

Typed authoring of workflows as task graphs, with their execution and a Pi extension to review and run them.

```ts
import { fn, workflow } from "cody-flow";

const greet = fn("greet", (name: string) => `Hello ${name}`);
const sign = fn("sign", async (text: string) => `${text}, Cody`);
const audit = fn("audit", (name: string) => name);

const hello = workflow("hello", (name: string) => {
  audit(name);
  return sign(greet(name));
});

const plan = hello.build("Ada");
// plan.graph has audit, greet, and sign; only greet -> sign is an edge.
```

## Values and construction

- Inputs and results are JSON values: strings, finite numbers, booleans, null,
  arrays and objects. Tasks and builders use fixed, required positional
  parameters. A task with no meaningful result can return null.
- Task bodies may be synchronous or return a Promise. Builders must be
  synchronous. Workflow build inputs are concrete values, not references.
- Wrapped task calls declare nodes without executing their bodies. Ordinary builder code and helper
  functions execute immediately; trusted TypeScript is not sandboxed.
- Every declared top-level node is run, even if its result is unused.
  Return selects output only; it adds no edges and prunes nothing.
- Each call has a distinct build-local node ID. Repeated references share
  a producer, and repeated arguments yield one dependency edge. IDs are
  not persistent identities or cache keys.
- References are opaque frozen objects. Passing them directly as positional
  arguments infers dependencies. Cross-build references and forged references
  are rejected at runtime.

**Do not use `if (ref)` or `await ref`.** Every reference is a truthy object,
even when its eventual value is false. Branch on results with `match` and
`when` instead; only concrete workflow inputs may select topology with `if`.

## Branching

`match` and `when` choose among calls declared in advance, using a result
that exists only when the workflow runs.

```ts
import { agent, branch, fn, match, Type, when, workflow } from "cody-flow";

// A function that picks a case returns one key: the case, with its payload.
const triage = fn(
  "triage",
  branch((failures: number) =>
    failures > 0 ? { fix: { count: failures } } : { report: null },
  ),
);
// An agent does the same with Type.Branches.
const triageAgent = agent("triage", {
  systemPrompt: "Decide whether the reported failures can be fixed.",
  prompt: (report: string) => report,
  returns: Type.Branches({
    fix: { description: "Defects that can be fixed.", value: Type.String() },
    report: { description: "Needs human judgement." },
  }),
});
const applyFix = fn("applyFix", (patch: string) => `applied ${patch}`);
const isLarge = fn("isLarge", (failures: number) => failures > 5);
const escalate = fn("escalate", (failures: number) => `escalated ${failures}`);
// A router with a literal-union return type can name a case directly.
const route = fn("route", (small: boolean): "fast" | "full" =>
  small ? "fast" : "full",
);

export default workflow("review", (failures: number) =>
  match(triageAgent(`There are ${failures} failures.`), {
    fix: (fix) => applyFix(fix), // fix is the payload's result
    report: () =>
      when(
        isLarge(failures),
        () => escalate(failures),
        () => null,
      ),
  }),
);
```

- Keys are a string-literal union (cases take no argument) or a `BranchRef`,
  the call of a `branch()` function or of an agent returning `Type.Branches`
  (cases receive the payload). A wide `string`, a boolean (use `when`), or a
  mix is a compile error. Annotate router return types, such as `: "fast" | "full"`.
- A case payload cannot be used directly as a `match` or `when` key; pass it
  to a task call and match on that call's result.
- Cases must be exhaustive, and extra cases are rejected. The third argument
  of `match` is reserved and cannot be used yet.
- `when(condition, then, otherwise)` needs both callbacks; write "do nothing" as `() => null`.
- Every case body runs once, while the graph is built, so all branches appear
  in review. Only the selected case's calls run, and unselected calls get no
  durable tasks. A case must return a value; `undefined` is an error.
- A result made inside a case can be used only inside it. After a `match`, use
  the match's result, which is the selected case's value.
- A match key that names no declared case, or a branch result without exactly
  one key, is rejected by the match, recorded as `flow.branch.rejected`, and
  fails the run. An agent output that does not fit its `Type.Branches` schema
  is refused by `complete_node`; if the agent exits without a valid result,
  its task fails.
- `engine.run(plan, { onEvent })` reports `task.started`, `task.completed`,
  `task.failed`, `branch.selected`, `branch.skipped`, `run.completed` and
  `run.failed`, synchronously after each is saved. A listener that throws is ignored.

## Workflow input compatibility

`Workflow.build` is a readonly function property rather than a method so
TypeScript's `strictFunctionTypes` checks its parameter types when workflows
are assigned to other variables. A workflow accepting only `"yes"` must not be
used where a workflow accepting any string is expected:

```ts
import { workflow, type Workflow } from "cody-flow";

const onlyYes = workflow("only-yes", (answer: "yes") => answer);
onlyYes.build("yes"); // Valid.

// Type error: onlyYes cannot handle arbitrary strings.
const wide: Workflow<[string], "yes"> = onlyYes;
wide.build("no"); // Would look valid through wide's type if assignment were allowed.
```

TypeScript exempts method parameter types from this strict assignment check.
Declaring `build` as a method would allow the assignment above, hiding the
builder's narrower input contract and permitting the invalid `wide.build("no")`
call. The readonly property also prevents replacing `build` through the workflow
interface; returned workflow objects are frozen at runtime.

## Plan representation

- `plan.graph` is a frozen renderer-independent snapshot. Its nodes are task
  calls (`kind: "task"`) and matches (`kind: "match"`); a match holds one
  subgraph per case. `graphNodes(graph)` lists every node, including those in cases.
- A task node has literal, reference and binding arguments and dependency IDs.
  It contains no callbacks or authoring references.
- The in-memory plan holds executable definitions separately; it is not a
  serializable execution contract. Building executes zero task bodies.
