import { task, workflow, type ResultRef, type Workflow } from "cody-flow";

const length = task("length", async (text: string) => text.length);
const twice = task("twice", (value: number) => value * 2);

const measure = workflow("measure", (text: string) => {
  const size = length(text);
  // @ts-expect-error A numeric result cannot supply a string parameter.
  length(size);
  // @ts-expect-error Task arguments retain their required positions.
  twice();
  return twice(size) satisfies ResultRef<number>;
});
measure.build("hello") satisfies { output: number | ResultRef<number> };
// @ts-expect-error Build inputs must match the builder's parameters.
measure.build(12);

const onlyYes = workflow("only-yes", (answer: "yes") => answer);
// @ts-expect-error A workflow accepting only "yes" cannot accept every string.
const wide: Workflow<[string], "yes"> = onlyYes;
void wide;

// @ts-expect-error Tasks take fixed positional arguments.
task("rest", (...values: string[]) => values.join(""));
// @ts-expect-error Task results must be scalar values.
task("object", () => ({ value: 1 }));
