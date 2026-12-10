---
name: cody-flow-authoring
description: Author an in-memory TypeScript workflow when the user asks Cody to create a workflow and visualize its dependency graph.
---

Use `create_workflow` with a complete TypeScript `source` string, not a prompt, path, Markdown fence or JSON graph. Supply concrete `inputs` in parameter order (or omit for a zero-argument workflow). Do not write a workflow file, prepare a run, or run the tasks.

Import `fn`, `agent`, and `workflow` from `cody-flow` as needed. Import schema builders with `import { Type } from "typebox"`; do not import from `@sinclair/typebox`, which is not available in workflow modules.

Define tasks at module scope. Default-export `workflow(name, synchronousBuilder)`. Calling a wrapped task in the builder declares a distinct invocation; passing its result directly to another task establishes an edge. Return a result reference or concrete JSON value. Do not await or branch on result references. Inputs and results are JSON values. Use `agent(name, { systemPrompt, prompt, returns })` for an interactive agent node; `returns` is a TypeBox schema. Optional `model: "provider/model-id"` on the reusable definition selects the initial model, not a lock. Omission delegates selection to the child-session backend, not necessarily the interactive parent's model. Explicit references resolve exactly against configured providers and registered models, including custom models; the first slash separates provider from the literal model ID (remaining slashes and colons are preserved). Malformed references, unknown identities, or unavailable authentication fail execution before the task prompt, without fallback. Credentials and endpoints stay in backend configuration; selection does not change global defaults. There are no per-call model overrides. Keep imports, module initialization, and builder free of I/O and other side effects: they execute during review. Never call task bodies directly.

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
import { agent, workflow } from "cody-flow";
import { Type } from "typebox";

const explain = agent("Explain topic", {
  systemPrompt: "Explain the given topic in one concise sentence.",
  prompt: (topic: string) => `Explain ${topic}.`,
  returns: Type.String(),
});

export default workflow("Explain a topic", (topic: string) => explain(topic));
```
