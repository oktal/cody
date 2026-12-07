---
name: cody-flow-authoring
description: Author an in-memory TypeScript workflow when the user asks Cody to create a workflow and visualize its dependency graph.
---

Use `create_workflow` with a complete TypeScript `source` string, not a prompt, path, Markdown fence or JSON graph. Supply concrete `inputs` in parameter order (or omit for a zero-argument workflow). Do not write a workflow file, prepare a run, or run the tasks.

Import `fn` and `workflow` from `cody-flow`. Define tasks at module scope. Default-export `workflow(name, synchronousBuilder)`. Calling a wrapped task in the builder declares a distinct invocation; passing its result directly to another task establishes an edge. Return a result reference or concrete JSON value. Do not await or branch on result references. Inputs and results are JSON values. Use `agent(name, { systemPrompt, prompt, returns })` for an interactive agent node; `returns` is a TypeBox schema. Keep imports, module initialization, and builder free of I/O and other side effects: they execute during review. Never call task bodies directly.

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
