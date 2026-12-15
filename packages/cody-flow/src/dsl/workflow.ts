import type { FixedArgs } from "#typing/arguments";
import type { Output, Value } from "./types.ts";

/** A reusable workflow declaration with the input types and eventual result of its builder. */
export interface WorkflowSpec<Args extends Value[], Result extends Value> {
  /** The workflow's display name. */
  readonly name: string;
  /** Declares tasks synchronously from concrete inputs and selects the workflow result. */
  readonly builder: (...args: Args) => Result | Output<Result>;
}

/**
 * Defines a workflow that builds a task graph from concrete inputs.
 *
 * The builder runs synchronously during preview, before execution is approved.
 * Ordinary code runs immediately, so side effects belong in tasks. Each task
 * call adds a node to the graph, even if nothing uses its result. Returning
 * a concrete value or a task output selects the workflow's result.
 *
 * @example
 * ```ts
 * const double = fn("double", (n: number) => n * 2);
 * export default workflow("quadruple", (n: number) => double(double(n)));
 * ```
 */
export function workflow<Args extends Value[], Result extends Value>(
  name: string,
  builder: ((...args: Args) => Result | Output<Result>) & FixedArgs<Args>,
): WorkflowSpec<Args, Result> {
  return Object.freeze({ name, builder });
}
