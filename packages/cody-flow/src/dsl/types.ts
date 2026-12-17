import type { TSchema } from "typebox";
import type { FixedArgs } from "#typing/arguments";
import type { Model, ModelId } from "./model.ts";

/** A concrete JSON value supplied to a workflow or exchanged between tasks. Numbers must be finite. */
export type Value =
  | string
  | number
  | boolean
  | null
  | readonly Value[]
  | { readonly [key: string]: Value };

declare const outputType: unique symbol;

/**
 * A deferred value produced by a node when the workflow runs.
 * Passing it directly to another node establishes a dependency.
 *
 * An output is neither a promise nor a concrete value. Awaiting it does not
 * resolve it, and `if (output)` always sees a truthy object, even when the
 * eventual value is `false`. `match` and `when` branch on deferred results.
 */
export interface Output<T extends Value> {
  /** Carries the eventual result type for TypeScript; no value is stored here at runtime. */
  readonly [outputType]: T;
}

declare const casesType: unique symbol;

/**
 * A decision naming one case and supplying its payload.
 * For example, `Branch<{ fix: number; skip: null }>` represents either
 * `{ fix: number }` or `{ skip: null }`.
 */
export type Branch<C extends Record<string, Value>> = {
  [K in keyof C & string]: { readonly [P in K]: C[K] };
}[keyof C & string];

/**
 * The deferred decision of a `branch` function or a `Type.Branches` agent.
 * Each callback in `match` receives the payload type for its own case.
 */
export interface BranchOutput<C extends Record<string, Value>>
  extends Output<Branch<C>> {
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [casesType]: C;
}

/** A reusable task that declares a distinct node and returns its deferred output on each call. */
export type Node<Args extends Value[], Result extends Value> = (
  ...inputs: Inputs<Args>
) => Output<Result>;

/** A task body that chooses one named case and returns its payload with the case name. */
export interface BranchBody<
  Args extends Value[],
  C extends Record<string, Value>,
> {
  /** Computes the chosen case and its payload from resolved inputs. */
  (...args: Args): Branch<C> | Promise<Branch<C>>;
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [casesType]: C;
}

/** The instructions, prompt, and response schema shared by calls to an agent. */
export interface AgentOptions<Args extends Value[], S extends TSchema> {
  /**
   * Initial model for each call. A string is read with `ModelId.parse` as `provider/name`,
   * splitting at the first slash; the part after it can contain further slashes.
   * When unspecified, the backend chooses. If the requested model is unavailable, the call fails.
   * The model can still change after startup.
   *
   * A `Model` also sets a reasoning effort. The runtime passes it straight to the backend, which
   * may silently run a level the model doesn't support at a nearby one instead.
   */
  readonly model?: string | ModelId | Model;
  /**
   * The directory where the agent starts.
   * A callback receives the resolved inputs for the task call.
   * If unset, the agent starts in the same directory as the workflow.
   */
  readonly cwd?: string | NoInfer<(...inputs: Args) => string>;
  /** Instructions shared by calls to this agent. */
  readonly systemPrompt: string;
  /** Builds the task message from resolved arguments. */
  readonly prompt: ((...inputs: Args) => string) & FixedArgs<Args>;
  /** Schema of the value supplied to downstream nodes. */
  readonly returns: S;
}

/** The program to run and how to handle its output and exit status for one `exec` call. */
export interface ExecOptions {
  /** Executable path or name resolved by the host. */
  executable: string;
  /** Literal arguments, without shell parsing or expansion. */
  args?: readonly string[];
  /** Working directory, relative to the workflow execution directory when not absolute. */
  cwd?: string;
  /** Whether to forward Cody's current environment before applying explicit overrides. When false or unspecified, the backend supplies the inherited environment. */
  inheritEnv?: boolean;
  /** Environment overrides applied after the inherited environment. */
  env?: Readonly<Record<string, string>>;
  /** Whether nonzero exit codes fail the node. Defaults to true. */
  rejectOnNonZeroExit?: boolean;
  /** Maximum retained tail in UTF-8 bytes, as a positive safe integer. Defaults to 1048576. */
  maxOutputBytes?: number;
}

/**
 * The concrete or deferred arguments a task accepts during construction.
 * For example, a `number` parameter accepts either a number or an `Output<number>`.
 * The task body receives a number in both cases.
 */
export type Inputs<Args extends Value[]> = {
  /** Each position accepts a value or a task result of the matching parameter type. */
  [Index in keyof Args]: Args[Index] | Output<Args[Index]>;
};

/** The part of a type that can pass between tasks as concrete JSON data. */
export type AsValue<T> = [T] extends [Value] ? T : T & Value;
