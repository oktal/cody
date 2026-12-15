import { declareMatch } from "#graph/build";
import type { FixedArgs } from "#typing/arguments";
import type {
  BranchHandlers,
  CasesOf,
  Exhaustive,
  MatchKey,
  MatchOutput,
  StringHandlers,
  ValidateBranchResults,
} from "#typing/branching";
import type { BranchBody, BranchOutput, Output, Value } from "./types.ts";

/**
 * Marks a function body for use with `fn` as a task that chooses one case.
 *
 * The function returns an object with exactly one key. The key names the
 * selected case, and its value is the payload. A case without data carries
 * `null`. If the result has more than one key or none, `match` fails the run.
 *
 * @example
 * ```ts
 * const triage = fn("triage", branch((failures: number) =>
 *   failures > 0 ? { fix: { count: failures } } : { report: null },
 * ));
 * ```
 */
export function branch<Args extends Value[], R extends object>(
  body: ((...args: Args) => R | Promise<R>) &
    FixedArgs<Args> &
    ValidateBranchResults<R>,
): BranchBody<Args, CasesOf<R>> {
  return body as never;
}

/**
 * Selects a case using the result of a `branch` function or a `Type.Branches` agent.
 *
 * Each declared case has one callback that receives its deferred payload.
 * All callbacks run synchronously during construction, but only the selected
 * case's tasks execute. Outputs created inside a case stay local to it.
 * The output of `match` carries the selected callback's return value.
 *
 * A payload cannot directly select another `match` or `when`. A task can
 * take the payload as input and make the next decision.
 *
 * @example
 * ```ts
 * const check = fn("check", branch((count: number) =>
 *   count > 0 ? { failed: count } : { passed: null },
 * ));
 * const describe = fn("describe", (count: number) => `${count} failures`);
 * export default workflow("status", (count: number) =>
 *   match(check(count), {
 *     failed: errors => describe(errors),
 *     passed: () => "All checks passed",
 *   }),
 * );
 * ```
 */
export function match<
  Cases extends Record<string, Value>,
  Handlers extends BranchHandlers<Cases>,
>(
  key: BranchOutput<Cases>,
  cases: Exhaustive<Handlers, keyof Cases>,
): MatchOutput<Handlers>;

/**
 * Selects a case using a task result typed as a union of string literals.
 *
 * Each possible string has exactly one callback, with no arguments. A plain
 * `string` is too broad to determine the required cases. All callbacks run
 * synchronously during construction, but only the selected case's tasks
 * execute. The output of `match` carries that case's return value.
 *
 * @example
 * ```ts
 * const route = fn("route", (small: boolean): "fast" | "full" =>
 *   small ? "fast" : "full",
 * );
 * export default workflow("timeout", (small: boolean) =>
 *   match(route(small), { fast: () => 10, full: () => 60 }),
 * );
 * ```
 */
export function match<Key extends string, Handlers extends StringHandlers<Key>>(
  key: MatchKey<Key>,
  cases: Exhaustive<Handlers, Key>,
): MatchOutput<Handlers>;

export function match(
  key: Output<Value>,
  cases: Readonly<Record<string, never>>,
): Output<Value> {
  if (arguments[2] !== undefined)
    throw new TypeError("match does not accept a fallback case yet");
  return declareMatch("match", key, cases);
}

/**
 * Selects between two cases using a deferred boolean result.
 *
 * Both callbacks run synchronously during construction. When the workflow
 * runs, only the selected case's tasks execute. Its return value becomes
 * the output of `when`. Both callbacks are required; `() => null` declares
 * a case with no work and no other result.
 *
 * @example
 * ```ts
 * const passed = fn("passed", (score: number) => score >= 50);
 * export default workflow("grade", (score: number) =>
 *   when(passed(score), () => "pass", () => "retry"),
 * );
 * ```
 */
export function when<A extends Value, B extends Value>(
  condition: Output<boolean>,
  then: () => A | Output<A>,
  otherwise: () => B | Output<B>,
): Output<A | B> {
  return declareMatch<A | B>("when", condition, {
    true: then,
    false: otherwise,
  });
}
