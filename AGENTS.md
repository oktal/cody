# Commenting style

- Give each named type and interface, including internal ones, a summary that stands on its own. Start with one concrete sentence about what it represents. For a simple concept, that sentence is enough.
- Describe what a type represents, what a function does, or what a setting means.
- Document behavior, not instructions to the reader. Prefer “When unspecified, the backend chooses” over “Omit to use the backend default.”
- Keep summaries independent of field lists and literal defaults that can change.
- Document individual fields where they are declared. Say what the field holds or identifies, not merely how the surrounding code uses it. For example, “The task’s display name and the function that performs its work” describes `definition`; “The same definition is used for every call” does not.
- Add a second sentence when a distinction changes what the reader should expect: a reusable definition versus one call, a value known during planning versus one produced during execution, or an ID valid in one build versus across builds.
- Describe each concept at its own level. Explain what it means to the caller without introducing neighboring types, internal machinery, or terminology the reader does not need yet.
- Match comment depth to what the reader needs to understand, not to the number of lines in the declaration. When a short type or function encodes a non-obvious rule, explain its effect where it is declared. A small example or a contrast (one accepted case, one rejected) can make the rule clearer than an abstract summary.
- Make examples understandable from the declaration alone. Prefer a concrete parameter type or a small contrast over an unexplained function name taken from a workflow, test, or design conversation. Keep examples needed to understand a declaration beside it; put longer walkthroughs in the README.
- Explain non-obvious behavior where it applies; do not narrate implementation details or coding-session history.
- Update generated comments through their source schemas, not by editing generated files.

Examples:

```ts
/** Concrete data passed into a workflow or exchanged between its tasks. */
export type Value = string | number | boolean | null;

/** A reference to the result of a specific task call, before that call runs. */
export interface ResultRef<T extends Value> {
  /** Carries the eventual result type for TypeScript; no value is stored here at runtime. */
  readonly [resultType]: T;
}
```
