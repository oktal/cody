---
name: cody-flow-authoring
description: Author an in-memory TypeScript workflow when the user asks Cody to create a workflow and visualize its dependency graph.
---

Use `create_workflow` with a complete TypeScript `source` string, not a prompt, path, Markdown fence or JSON graph. Supply concrete `inputs` in parameter order (or omit for a zero-argument workflow). Do not write a workflow file, prepare a run, or run the tasks.

Import `fn`, `agent`, and `workflow` from `cody-flow` as needed. Import schema builders with `import { Type } from "cody-flow"`; do not import from `@sinclair/typebox`, which is not available in workflow modules.

Define tasks at module scope. Default-export `workflow(name, synchronousBuilder)`. Calling a wrapped task in the builder declares a distinct invocation; passing its result directly to another task establishes an edge. Return a result reference or concrete JSON value. Do not await or use `if` on result references; choose between calls with `match` and `when`. Inputs and results are JSON values. Use `agent(name, { systemPrompt, prompt, returns })` for an interactive agent node; `returns` is a TypeBox schema. Optional `model: "provider/model-id"` on the reusable definition selects the initial model, not a lock. Omission delegates selection to the child-session backend, not necessarily the interactive parent's model. Explicit references resolve exactly against configured providers and registered models, including custom models; the first slash separates provider from the literal model ID (remaining slashes and colons are preserved). Malformed references, unknown identities, or unavailable authentication fail execution before the task prompt, without fallback. Credentials and endpoints stay in backend configuration; selection does not change global defaults. There are no per-call model overrides. Keep imports, module initialization, and builder free of I/O and other side effects: they execute during review. Never call task bodies directly.

Example module (with `inputs: ["Release notes"]`):

```ts
import { fn, workflow } from "cody-flow";
const outline = fn("Outline", (topic: string) => topic.trim());
const headline = fn("Headline", (text: string) => text.toUpperCase());
const summary = fn("Summary", (text: string) => text.slice(0, 100));
const assemble = fn("Assemble", (title: string, body: string) => `${title}\n${body}`);
export default workflow("release-notes", (topic: string) => {
  const draft = outline(topic);
  return assemble(headline(draft), summary(draft));
});
```

Agent example (with `inputs: ["Cody"]`):

```ts
import { agent, Type, workflow } from "cody-flow";

const explain = agent("Explain topic", {
  systemPrompt: "Explain the given topic in one concise sentence.",
  prompt: (topic: string) => `Explain ${topic}.`,
  returns: Type.String(),
});

export default workflow("Explain a topic", (topic: string) => explain(topic));
```

Branching: `match(key, cases)` and `when(condition, then, otherwise)` choose among calls declared in advance. All branches are built and shown for review; only the selected one runs.

- A `match` key is a result that is either a string-literal union, with cases taking no argument, or a `BranchRef` (the call of a `branch()` function or of a `Type.Branches` agent), with cases receiving the payload. Annotate the router's return type (`(): "fast" | "full"`); a wide `string` or boolean does not compile. Cases must be exhaustive, with no extras. Use `when` for booleans; both callbacks are required, and "do nothing" is `() => null`.
- A function that picks a branch is wrapped in `branch(...)` and returns a one-key object: `{ fix: payload }` or `{ report: null }`. A key naming no declared case, or a branch result without exactly one key, is rejected by the `match` and fails the run. An agent output that does not fit its schema is refused by `complete_node`. An agent uses `returns: Type.Branches({ fix: { description, value: Type.String() }, report: { description } })`.
- Every case must return a value or result, never `undefined`. A result created in a case can be used only in that case; use the value of `match` or `when` afterwards.

```ts
import { branch, fn, match, workflow } from "cody-flow";

const triage = fn("Triage", branch((failures: number) =>
  failures > 0 ? { fix: { count: failures } } : { report: null },
));
const applyFix = fn("Apply fix", (fix: { count: number }) => `fixed ${fix.count}`);
const writeReport = fn("Write report", (_notes: null) => "reported");

export default workflow("triage", (failures: number) =>
  match(triage(failures), {
    fix: (fix) => applyFix(fix),
    report: (notes) => writeReport(notes),
  }),
);
```
