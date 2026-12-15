import type { Static, TSchema } from "typebox";
import type { CommandResult } from "cody-core";
import { declareTask } from "#graph/build";
import { Agent, Exec, Fn } from "#nodes/definitions";
import type { FixedArgs } from "#typing/arguments";
import type { TBranches } from "./schema.ts";
import type {
  AgentOptions,
  ExecOptions,
  AsValue,
  Inputs,
  BranchBody,
  BranchOutput,
  Node,
  Value,
} from "./types.ts";

export type { CommandResult } from "cody-core";

/**
 * Defines a reusable task that chooses a case and supplies its payload.
 *
 * The `branch` body receives resolved inputs when the task runs. Its single
 * result key selects a case in `match`, and the value supplies that case's payload.
 *
 * @example
 * ```ts
 * const check = fn("check", branch((errors: number) =>
 *   errors > 0 ? { failed: errors } : { passed: null },
 * ));
 * export default workflow("status", (errors: number) =>
 *   match(check(errors), { failed: count => count, passed: () => 0 }),
 * );
 * ```
 */
export function fn<Args extends Value[], C extends Record<string, Value>>(
  name: string,
  body: BranchBody<Args, C>,
): (...inputs: Inputs<Args>) => BranchOutput<C>;
/**
 * Defines a reusable task that runs a synchronous or asynchronous function.
 *
 * Each call in a workflow builder declares a separate task without running
 * the function. Passing its output to another task makes that task wait for
 * the result. Both functions receive concrete values when they run.
 *
 * @example
 * ```ts
 * const trim = fn("trim", (text: string) => text.trim());
 * const length = fn("length", (text: string) => text.length);
 * export default workflow("measure", (text: string) => length(trim(text)));
 * ```
 */
export function fn<Args extends Value[], Result extends Value>(
  name: string,
  body: ((...args: Args) => Result | Promise<Result>) & FixedArgs<Args>,
): Node<Args, Result>;
export function fn(
  name: string,
  body: (...args: Value[]) => Value | Promise<Value>,
): unknown {
  return declareTask(new Fn(name, body));
}

/**
 * Defines a reusable task that asks an AI agent to choose one case.
 *
 * The agent receives a prompt built from resolved inputs when the task runs.
 * `Type.Branches` describes the choices and the payload each case accepts.
 * The task's output can select a case in `match`.
 *
 * @example
 * ```ts
 * const triage = agent("triage", {
 *   systemPrompt: "Decide whether this report needs clarification.",
 *   prompt: (report: string) => report,
 *   returns: Type.Branches({
 *     ask: { description: "Ask a follow-up question.", value: Type.String() },
 *     accept: { description: "The report is complete." },
 *   }),
 * });
 * ```
 */
export function agent<Args extends Value[], C extends Record<string, Value>>(
  name: string,
  options: AgentOptions<Args, TBranches<C>>,
): (...inputs: Inputs<Args>) => BranchOutput<C>;
/**
 * Defines a reusable task that delegates work to an AI agent.
 *
 * When the task runs, the agent receives the system prompt and a message
 * built from resolved inputs. Its response must satisfy the `returns` schema,
 * which also determines the result type available to downstream tasks.
 *
 * @example
 * ```ts
 * const summarize = agent("summarize", {
 *   systemPrompt: "Summarize the supplied text in one sentence.",
 *   prompt: (text: string) => text,
 *   returns: Type.String(),
 * });
 * ```
 */
export function agent<Args extends Value[], S extends TSchema>(
  name: string,
  options: AgentOptions<Args, S>,
): Node<Args, AsValue<Static<S>>>;
export function agent(
  name: string,
  options: AgentOptions<Value[], TSchema>,
): unknown {
  return declareTask(new Agent(name, options));
}

/**
 * Defines a reusable task that runs an external program.
 *
 * When the task runs, the synchronous callback builds a command from resolved
 * inputs. Arguments pass directly to the program without shell expansion.
 * The result includes the exit code, the tail of the combined output, and
 * whether that output was truncated. By default, a nonzero exit code fails the task.
 *
 * @example
 * ```ts
 * const diff = exec("diff", (base: string) => ({
 *   executable: "git",
 *   args: ["diff", base],
 * }));
 * ```
 */
export function exec<Args extends Value[]>(
  name: string,
  command: ((...inputs: Args) => ExecOptions) & FixedArgs<Args>,
): Node<Args, CommandResult> {
  return declareTask(new Exec(name, command));
}
