# cody-flow

Declarative TypeScript authoring only. No executor, persistence, agents, or Pi
extension is included.

```ts
import { task, workflow } from "cody-flow";

const greet = task("greet", (name: string) => `Hello ${name}`);
const sign = task("sign", async (text: string) => `${text}, Cody`);
const audit = task("audit", (name: string) => name);

const hello = workflow("hello", (name: string) => {
  audit(name);
  return sign(greet(name));
});

const plan = hello.build("Ada");
// plan.graph has audit, greet, and sign; only greet -> sign is an edge.
```

## Values and construction

- Inputs and eventual results are strings, finite numbers, booleans, or null.
  Tasks and builders use fixed, required positional parameters, including zero
  parameters. Optional/rest parameters, undefined/void, arrays, objects, nested
  references, and multiple outputs are outside this initial API. A task with no
  meaningful result can return null.
- Task bodies may be synchronous or return a Promise of a scalar. Builders must
  be synchronous and return one scalar or result reference. Workflow build inputs
  are concrete scalars, not references.
- Wrapped task calls declare nodes without executing their bodies. Ordinary builder code and helper
  functions execute immediately; trusted TypeScript is not sandboxed.
- Every declared node remains in the graph, even if its result is unused.
  Return selects output only; it adds no edges and prunes nothing.
- Each call has a distinct build-local node ID. Repeated references share
  a producer, and repeated arguments yield one dependency edge. Repeated calls
  of the same task share a definition, not a node. Display names need not
  be unique. IDs are not persistent identities or cache keys.
- References are opaque frozen objects. Passing them directly as positional
  arguments infers dependencies. Cross-build references (including earlier
  builds of the same workflow) and forged references are rejected at runtime.

TypeScript checks parameter/result compatibility and arity. Runtime checks reject
unsupported literal values, foreign references, and asynchronous builder outputs;
there are no runtime schemas for parameter-specific types or eventual results.
Task result validation belongs at a future execution boundary.

**Do not branch on or await unresolved references.** TypeScript does not prevent
`if (ref)` or `Boolean(ref)`: every reference is a truthy JavaScript object,
even when its eventual value is false. Primitive coercion throws, but truthiness
and equality cannot be intercepted. Awaiting a reference does not resolve it;
async builders are rejected. Only concrete workflow inputs may select topology.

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

- `task.definition` holds the reusable task name and original body.
- `plan.tasks` binds build-local task IDs to definitions used in that build.
  Heterogeneous body argument types are erased to `never` in this registry;
  typed authoring calls retain their parameter tuples on the task wrapper.
- `plan.graph` is a frozen renderer-independent snapshot containing node
  records, literal/reference positional arguments, dependency IDs, and selected
  output. It contains no callbacks or authoring references.
- `plan.output` is the builder's typed scalar/reference selection, not a resolved
  task result. The in-memory plan holds executable definitions separately; it
  is not a serializable execution contract.

Building executes zero task bodies. Nested builds restore the outer construction
context but cannot pass references between graphs. Builder failures also restore
context. Successful builds return frozen snapshots.
