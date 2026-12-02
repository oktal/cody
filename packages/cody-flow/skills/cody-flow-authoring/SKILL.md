---
name: cody-flow-authoring
description: Author an in-memory TypeScript workflow when the user asks Cody to create a workflow and visualize its dependency graph.
---

Use `create_workflow` with a complete TypeScript `source` string, not a prompt, path, Markdown fence or JSON graph. Supply concrete `inputs` in parameter order (or omit for a zero-argument workflow). Do not write a workflow file, prepare a run, or run the tasks.

Import `task` and `workflow` from `cody-flow`. Define tasks at module scope. Default-export `workflow(name, synchronousBuilder)`. Calling a wrapped task in the builder declares a distinct invocation; passing its result directly to another task establishes an edge. Return a result reference or scalar. Do not await or branch on result references. Inputs and eventual results are strings, finite numbers, booleans or null. Keep imports, module initialization, and builder free of I/O and other side effects: they execute during review. Never call task bodies directly.

Example module (with `inputs: ["Release notes"]`):

```ts
import { task, workflow } from "cody-flow";
const outline = task("Outline", (topic: string) => topic.trim());
const headline = task("Headline", (text: string) => text.toUpperCase());
const summary = task("Summary", (text: string) => text.slice(0, 100));
const assemble = task("Assemble", (title: string, body: string) => `${title}\n${body}`);
export default workflow("release-notes", (topic: string) => {
  const draft = outline(topic);
  return assemble(headline(draft), summary(draft));
});
```
