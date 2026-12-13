import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import type { Static, TSchema } from "typebox";
import {
  declareMatch,
  declareTask,
  runBuild,
  validateValue,
  type PlannedTask,
} from "./build.ts";
import { inheritedExtensionArgs } from "./extension-args.ts";
import { registry } from "./registry.ts";
import type { AsValue, TBranches } from "./type.ts";
import type {
  CodyTypeError,
  CommandResult,
  CommandSpec,
  HerdrMux,
  Mux,
  SessionId,
} from "cody-core";
export type { CommandResult } from "cody-core";
import { resolve } from "node:path";
import { validateAgentOutput, type NodeStore } from "./store.ts";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import type { WorkflowEngine } from "./engine.ts";
export { WorkflowEngine } from "./engine.ts";
export { Type } from "./type.ts";
export type { BranchCase, Static, TSchema } from "./type.ts";
export type { WorkflowEngineOptions, WorkflowSource } from "./engine.ts";

/** Concrete data passed into a workflow or exchanged between its tasks. */
export type Value =
  | string
  | number
  | boolean
  | null
  | readonly Value[]
  | { readonly [key: string]: Value };

declare const resultType: unique symbol;

/** A reference to the result of a specific task call, before that call runs. */
export interface ResultRef<T extends Value> {
  /** Carries the eventual result type for TypeScript; no value is stored here at runtime. */
  readonly [resultType]: T;
}

declare const casesType: unique symbol;

/**
 * The value that selects one case of a match: an object with exactly one key, the case name, whose
 * value is that case's payload.
 *
 * How it works, following `C = { fix: number; skip: null }`:
 *
 * 1. The mapped type turns each case into a one-key object.
 *    Example: `{ fix: { readonly fix: number }; skip: { readonly skip: null } }`.
 * 2. `[keyof C & string]` reads those objects as one union.
 *    Example: `{ readonly fix: number } | { readonly skip: null }`.
 */
export type Branch<C extends Record<string, Value>> = {
  [K in keyof C & string]: { readonly [P in K]: C[K] };
}[keyof C & string];

/**
 * A reference to the result of a task call that chooses a case, such as a `branch()` function
 * or an agent returning `Type.Branches`. It carries the payload type of every case so `match`
 * can give each case function its payload.
 */
export interface BranchRef<C extends Record<string, Value>>
  extends ResultRef<Branch<C>> {
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [casesType]: C;
}

/**
 * The arguments a task accepts while the graph is being built.
 * A parameter of type `number`, for example, accepts either a number or a
 * reference to a call that will produce one. The task body receives a number in both cases.
 */
type Inputs<Args extends Value[]> = {
  /** Each position accepts a value or a task result of the matching parameter type. */
  [Index in keyof Args]: Args[Index] | ResultRef<Args[Index]>;
};

/**
 * Rejects task bodies and workflow builders that take an unbounded number of arguments.
 * For `(name: string, count: number)`, the argument tuple has length `2`:
 * intersecting the function type with `unknown` leaves it unchanged.
 * For `(...names: string[])`, the length is `number`: intersecting with `never`
 * makes the function inadmissible at definition time.
 */
type FixedArgs<Args extends Value[]> = number extends Args["length"]
  ? never
  : unknown;

/** Resources available during one node execution. */
export interface ExecutionContext {
  /** Identity of the enclosing workflow run. */
  readonly runId: string;
  /** Title of the enclosing workflow. */
  readonly workflowName: string;
  /** Working directory for node commands. */
  readonly cwd: string;
  /** Temporary input and output for this call. */
  readonly store: NodeStore;
  /** Terminal host for interactive programs. */
  readonly mux: Mux & Pick<HerdrMux, "isRunning">;
  /** Cancellation signal for this execution, when provided. */
  readonly signal: AbortSignal;
}

/** Reusable work that executes with concrete inputs. */
export interface NodeDefinition<Args extends Value[], Result extends Value> {
  /** Display name shared by calls to this definition. */
  readonly name: string;
  /** Executes one call with resolved inputs. */
  execute(context: ExecutionContext, ...inputs: Args): Result | Promise<Result>;
}

/** A callable that adds a graph node and returns a reference to its eventual result. */
export type Node<Args extends Value[], Result extends Value> = (
  ...inputs: Inputs<Args>
) => ResultRef<Result>;

/** Instructions and return contract of an agent-backed node. */
export interface AgentOptions<Args extends Value[], S extends TSchema> {
  /**
   * Initial model for each call, written as `provider/model-id`. When unspecified, the backend chooses.
   * The first slash separates the provider from the model ID, which can contain further slashes.
   * If the requested model is unavailable, the call fails. The model can still change after startup.
   */
  readonly model?: string;
  /** Instructions shared by calls to this agent. */
  readonly systemPrompt: string;
  /** Builds the task message from resolved arguments. */
  readonly prompt: ((...inputs: Args) => string) & FixedArgs<Args>;
  /** Schema of the value supplied to downstream nodes. */
  readonly returns: S;
}

/** A literal program invocation and its completion policy for one exec call. */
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
 * Executes a program in the background and waits for termination
 */
class Exec<Args extends Value[]>
  implements NodeDefinition<Args, CommandResult>
{
  /**
   * Command display name
   */
  readonly name: string;

  /**
   * Builds the command invocation from runtime inputs.
   */
  private readonly command: (...inputs: Args) => ExecOptions;

  constructor(name: string, command: (...inputs: Args) => ExecOptions) {
    this.name = name;
    this.command = command;
  }

  async execute(
    context: ExecutionContext,
    ...inputs: Args
  ): Promise<CommandResult> {
    const { mux, signal } = context;
    const options = this.command(...inputs);
    const { maxOutputBytes = 1048576, rejectOnNonZeroExit = true } = options;
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
      throw new Error("maxOutputBytes must be a positive safe integer");
    }

    signal.throwIfAborted();

    const command = this.resolveCommand(options, context.cwd);
    const session = await mux.start(command);

    let result: CommandResult;

    try {
      signal.throwIfAborted();
      await this.tryShowSession(context, session);
      result = await mux.wait(session, { maxOutputBytes, signal });
    } catch (error) {
      try {
        await mux.stop(session);
      } catch (stopError) {
        console.warn(
          `Could not stop command session ${session}. It may still be running.`,
          stopError,
        );
      }

      throw error;
    }

    if (rejectOnNonZeroExit && result.exitCode !== 0) {
      throw new Error(
        `Command '${this.name}' exited with code ${result.exitCode}`,
      );
    }

    return result;
  }

  /** Builds a command with its working directory resolved against the execution directory. */
  private resolveCommand(
    options: ExecOptions,
    executionDirectory: string,
  ): CommandSpec {
    const command: CommandSpec = {
      executable: options.executable,
      cwd: resolve(executionDirectory, options.cwd ?? "."),
    };

    if (options.args !== undefined) {
      command.args = options.args;
    }

    if (options.inheritEnv !== undefined) {
      command.inheritEnv = options.inheritEnv;
    }

    if (options.env !== undefined) {
      command.env = options.env;
    }

    return command;
  }

  /** Attempts to display a session, returning false if unavailable or unsuccessful. */
  private async tryShowSession(
    context: ExecutionContext,
    session: SessionId,
  ): Promise<boolean> {
    const { mux } = context;

    if (!mux.show) {
      return false;
    }

    try {
      await mux.show(session, {
        title: `${context.workflowName}-${this.name}`,
        group: {
          key: context.runId,
          title: context.workflowName,
        },
        parent: mux.currentSession,
      });

      return true;
    } catch {
      return false;
    }
  }
}

/** A node definition backed by a TypeScript function. */
class Function<Args extends Value[], Result extends Value>
  implements NodeDefinition<Args, Result>
{
  readonly name: string;
  private readonly body: (...inputs: Args) => Result | Promise<Result>;

  constructor(
    name: string,
    body: (...inputs: Args) => Result | Promise<Result>,
  ) {
    this.name = name;
    this.body = body;
  }

  execute(context: ExecutionContext, ...inputs: Args) {
    return awaitWithContext(
      Promise.resolve(this.body(...inputs)),
      withAbortSignal(context.signal, BACKGROUND_CONTEXT),
    );
  }
}

/** A node definition backed by a prompted agent. */
class Agent<Args extends Value[], S extends TSchema>
  implements NodeDefinition<Args, AsValue<Static<S>>>
{
  readonly name: string;
  readonly options: AgentOptions<Args, S>;

  constructor(name: string, options: AgentOptions<Args, S>) {
    this.name = name;
    this.options = Object.freeze({ ...options });
  }

  async execute(
    context: ExecutionContext,
    ...inputs: Args
  ): Promise<AsValue<Static<S>>> {
    const { store, signal, mux } = context;
    signal.throwIfAborted();
    await store.writeInput({
      ...(this.options.model === undefined
        ? {}
        : { model: this.options.model }),
      systemPrompt: this.options.systemPrompt,
      prompt: this.options.prompt(...inputs),
      returns: this.options.returns,
    });
    signal.throwIfAborted();
    const session = await mux.start({
      executable: process.execPath,
      args: [
        fileURLToPath(new URL("../../../bin/cody", import.meta.url)),
        ...inheritedExtensionArgs(process.argv.slice(2)),
      ],
      cwd: context.cwd,
      env: { CODY_FLOW_NODE_DIR: store.path },
    });
    try {
      signal.throwIfAborted();
      try {
        await mux.show?.(session, {
          title: `${context.workflowName}-${this.name}`,
          group: { key: context.runId, title: context.workflowName },
          parent: mux.currentSession,
        });
      } catch (error) {
        console.warn(
          `Could not show agent ${session}; its execution continues.`,
          error,
        );
      }
      return await this.waitForOutput(session, context);
    } catch (error) {
      try {
        if (await mux.isRunning(session).catch(() => true))
          await mux.stop(session);
      } catch (stopError) {
        console.warn(`Could not stop ${session}:`, stopError);
      }
      throw error;
    }
  }

  private async waitForOutput(
    session: SessionId,
    { store, mux, signal }: ExecutionContext,
  ) {
    for (;;) {
      signal.throwIfAborted();
      const output = await store.readOutput();
      if (output !== undefined)
        return validateAgentOutput(this.options.returns, output);
      if (!(await mux.isRunning(session))) {
        const last = await store.readOutput();
        if (last !== undefined)
          return validateAgentOutput(this.options.returns, last);
        throw new Error(
          `Agent '${this.name}' exited without submitting a result`,
        );
      }
      await pause(500, undefined, { signal });
    }
  }
}

/**
 * Identifies where a task input or workflow output gets its value.
 * A literal is known when the graph is built. A reference identifies the node
 * that must produce the value when the graph runs.
 */
export type Argument =
  | {
      /** The value is already known when the graph is built. */
      readonly kind: "literal";
      /** The concrete value supplied by the builder. */
      readonly value: Value;
    }
  | {
      /** The value will come from a task call when the graph runs. */
      readonly kind: "reference";
      /** Identifies the call whose result supplies this value. */
      readonly nodeId: string;
    }
  | {
      /** The value is the payload of the branch that a match selects when the graph runs. */
      readonly kind: "binding";
      /** Identifies the match whose selected branch supplies the payload; valid only inside that match's cases. */
      readonly matchId: string;
    };

/**
 * One planned call to a task in the workflow graph.
 * Calling the same task twice creates two nodes, even with identical inputs.
 * Using one call’s result in multiple places does not create another node for that call.
 */
export interface TaskNode {
  /** Distinguishes a task call from a match. */
  readonly kind: "task";
  /** The declared display name of the invoked task; names need not be unique. */
  readonly name: string;
  /** Identifies this particular call within the graph. */
  readonly id: string;
  /** Identifies the reusable task definition in this plan. */
  readonly taskId: string;
  /** Inputs in parameter order, including repeated references to the same result. */
  readonly arguments: readonly Argument[];
  /** Calls whose results are required. Using one result twice adds only one dependency; bindings add none. */
  readonly dependencies: readonly string[];
}

/** The calls declared inside one case of a match, and the value that case produces. */
export interface Subgraph {
  /** Calls declared in this case, including matches nested in it. They run only if the case is selected. */
  readonly nodes: readonly GraphNode[];
  /** The value the match takes when this case is selected, encoded like a workflow output. */
  readonly output: Argument;
}

/**
 * A choice among subgraphs declared in advance, made when the workflow runs.
 * A `when` is a match on a boolean with the cases `true` and `false`.
 */
export interface MatchNode {
  /** Distinguishes a match from a task call. */
  readonly kind: "match";
  /** Identifies this match within the graph; IDs are shared with task calls. */
  readonly id: string;
  /** Which authoring function declared the match, so a review can label it. */
  readonly display: "match" | "when";
  /** Always a reference: a key known while building is rejected. */
  readonly key: Argument;
  /** The declared cases in declaration order, keyed by case name. The record has no prototype. */
  readonly cases: Readonly<Record<string, Subgraph>>;
  /** The call that produces the key. The choice waits for nothing else. */
  readonly dependencies: readonly string[];
}

/** One entry in a plan graph: a task call or a choice among subgraphs. */
export type GraphNode = TaskNode | MatchNode;

/**
 * The complete plan of calls for one workflow build.
 * Each task node represents one call, even when several calls use the same function.
 * An edge means one call needs another’s result. If two calls need the same result,
 * both depend on the same node. Calls remain in the graph even if their results are unused.
 */
export interface Graph {
  /** The top-level calls, including those whose results the workflow does not return. Calls inside cases are reached through their match. */
  readonly nodes: readonly GraphNode[];
  /** The selected workflow output, encoded as a literal or a producing call's ID. */
  readonly output: Argument;
}

/** Returns every node of the graph, including those inside cases, in ID order. */
export function graphNodes(graph: Pick<Graph, "nodes">): GraphNode[] {
  const all: GraphNode[] = [];
  const visit = (nodes: readonly GraphNode[]) => {
    for (const node of nodes) {
      all.push(node);
      if (node.kind === "match")
        for (const subgraph of Object.values(node.cases)) visit(subgraph.nodes);
    }
  };
  visit(graph.nodes);
  return all;
}

/**
 * The task graph produced by one workflow build.
 * It retains the context needed to prepare that graph for execution.
 */
export interface LogicalPlan<Result extends Value> {
  /** The exact entry source and filename from which this workflow was loaded. */
  readonly module: WorkflowModule;
  /** Concrete workflow arguments in parameter order. */
  readonly inputs: readonly Value[];
  /** The name declared by the workflow definition. */
  readonly name: string;
  /** The task calls, their inputs and dependencies, and the selected output. */
  readonly graph: Graph;
  /**
   * Binds the graph to its executable task definitions.
   * Returns a physical plan without rebuilding the graph or running tasks.
   */
  readonly prepare: () => PhysicalPlan<Result>;
}

/** The TypeScript module that defines a workflow. */
export interface WorkflowModule {
  /** The source text evaluated when the workflow was loaded. */
  readonly source: string;
  /** The real or synthetic filename used to resolve imports. */
  readonly filename: string;
}

/** One planned task call bound to its executable definition. */
export interface PhysicalTask extends TaskNode {
  /** The reusable work invoked by this call. */
  readonly definition: NodeDefinition<never, Value>;
}

/** A planned call that is ready to execute, or a choice among planned subgraphs. */
export type PhysicalNode = PhysicalTask | MatchNode;

/** Identifies the case of a match that a node is declared in. */
export interface CaseScope {
  /** The match whose case contains the node. */
  readonly matchId: string;
  /** The name of that case. */
  readonly case: string;
}

/** A progress notification from a running workflow. */
export type RunEvent =
  | {
      /** A task call began executing. */
      readonly kind: "task.started";
      /** Identifies the task call that started. */
      readonly nodeId: string;
    }
  | {
      /** A task call finished with a result. */
      readonly kind: "task.completed";
      /** Identifies the task call that completed. */
      readonly nodeId: string;
    }
  | {
      /** A task call finished with an error. */
      readonly kind: "task.failed";
      /** Identifies the task call that failed. */
      readonly nodeId: string;
      /** Why the call failed. */
      readonly message: string;
    }
  | {
      /** A match chose one of its cases. */
      readonly kind: "branch.selected";
      /** Identifies the match that chose a case. */
      readonly nodeId: string;
      /** The name of the case the match chose. */
      readonly case: string;
    }
  | {
      /** A case of a match was not chosen, so its calls will not run. */
      readonly kind: "branch.skipped";
      /** Identifies the match that left a case unchosen. */
      readonly nodeId: string;
      /** The name of a case the match did not choose; its calls will not run. */
      readonly case: string;
    }
  | {
      /** The workflow finished with its output. */
      readonly kind: "run.completed";
    }
  | {
      /** The workflow stopped because a call failed or a match could not choose. */
      readonly kind: "run.failed";
      /** Identifies the call or match that stopped the run. */
      readonly nodeId: string;
      /** Why the run stopped. */
      readonly message: string;
    };

/**
 * Receives progress as a workflow runs. Each event is delivered synchronously after
 * the corresponding record is saved. A listener that throws is logged and does not affect the run.
 */
export type RunEventListener = (event: RunEvent) => void;

/** Options shared by the ways of running a plan. */
export interface RunOptions {
  /** Cancels the run when aborted. */
  readonly signal?: AbortSignal;
  /** Receives progress events. */
  readonly onEvent?: RunEventListener;
}

/** A bound workflow graph with scheduling indexes prepared before execution. */
export class PhysicalPlan<Result extends Value> {
  /** The source, inputs, and graph selected for execution. */
  readonly logical: LogicalPlan<Result>;
  /** Every call in all cases, in ID order; task calls are bound to their executable definitions. */
  readonly nodes: readonly PhysicalNode[];
  /** Top-level calls with no dependencies, ready when execution starts. Calls inside cases start only once their case is selected. */
  readonly roots: readonly PhysicalNode[];
  /** Direct consumers of each call's result, indexed by producing call ID. Includes calls inside cases. */
  readonly dependents: ReadonlyMap<string, readonly PhysicalNode[]>;
  /** Every call, indexed by ID. */
  readonly byId: ReadonlyMap<string, PhysicalNode>;
  /** The case that declares each call, indexed by call ID. Top-level calls have no entry. */
  readonly scopes: ReadonlyMap<string, CaseScope>;

  constructor(logical: LogicalPlan<Result>, tasks: readonly PlannedTask[]) {
    this.logical = logical;
    const definitions = new Map(
      tasks.map((task) => [task.id, task.definition]),
    );
    const bound = new Map<string, PhysicalNode>();
    const scopes = new Map<string, CaseScope>();
    const bind = (nodes: readonly GraphNode[], scope?: CaseScope) => {
      for (const node of nodes) {
        bound.set(
          node.id,
          node.kind === "task"
            ? Object.freeze({
                ...node,
                definition: definitions.get(node.taskId)!,
              })
            : node,
        );
        if (scope) scopes.set(node.id, Object.freeze(scope));
        if (node.kind === "match")
          for (const [name, subgraph] of Object.entries(node.cases))
            bind(subgraph.nodes, { matchId: node.id, case: name });
      }
    };
    bind(logical.graph.nodes);
    this.nodes = Object.freeze(
      graphNodes(logical.graph).map((node) => bound.get(node.id)!),
    );
    this.roots = Object.freeze(
      this.nodes.filter(
        (node) => !scopes.has(node.id) && !node.dependencies.length,
      ),
    );
    const dependents = new Map<string, PhysicalNode[]>(
      this.nodes.map((node) => [node.id, []]),
    );
    for (const node of this.nodes) {
      for (const dependency of node.dependencies)
        dependents.get(dependency)!.push(node);
    }
    this.dependents = new Map(
      [...dependents].map(([id, nodes]) => [id, Object.freeze(nodes)]),
    );
    this.byId = bound;
    this.scopes = scopes;
    Object.freeze(this);
  }

  /** Executes this prepared graph and returns its selected output. */
  execute(
    engine: Pick<WorkflowEngine, "run">,
    options: RunOptions = {},
  ): Promise<Result> {
    return engine.run(this, options);
  }
}

/**
 * A reusable recipe for building a plan from known inputs.
 * Each build creates a separate graph. The recipe can use its inputs to decide
 * which calls to include, but task results are not yet available to make that decision.
 */
export interface Workflow<Args extends Value[], Result extends Value> {
  /** Name carried by each plan built from this workflow. */
  readonly name: string;
  /**
   * Builds a plan from concrete inputs without running its tasks.
   */
  readonly build: (...args: Args) => LogicalPlan<Result>;
}

/**
 * Defines reusable work as a function that receives concrete inputs.
 * Calling the returned task during a workflow build adds one node without running
 * the body. The call returns a placeholder for its result, even if the body is async.
 * Passing that placeholder to another task makes the second call depend on the first.
 *
 * @example
 * ```ts
 * const trim = fn("trim", (text: string) => text.trim());
 * const length = fn("length", (text: string) => text.length);
 * const measure = workflow("measure", (text: string) => {
 *   const trimmed = trim(text); // A placeholder, not the trimmed string.
 *   return length(trimmed);     // At execution, length receives the actual string.
 * });
 * ```
 */
export function fn<Args extends Value[], C extends Record<string, Value>>(
  name: string,
  body: BranchBody<Args, C>,
): (...inputs: Inputs<Args>) => BranchRef<C>;
export function fn<Args extends Value[], Result extends Value>(
  name: string,
  body: ((...args: Args) => Result | Promise<Result>) & FixedArgs<Args>,
): Node<Args, Result>;
export function fn(
  name: string,
  body: (...args: Value[]) => Value | Promise<Value>,
): unknown {
  return addNode(new Function(name, body));
}

/**
 * The non-optional keys of an object type, as a union. For `{ fix: number; note?: string }` this
 * is `"fix"`. For `{}` it is `never`.
 *
 * How it works, following `T = { fix: number; note?: string }`:
 *
 * 1. It goes through every key `K` of `T`, and `Pick<T, K>` builds an object type with only that key.
 *    Example: `Pick<T, "fix">` is `{ fix: number }`, and `Pick<T, "note">` is `{ note?: string }`.
 * 2. Each optional key becomes `never`, and each other key becomes its own name. To tell them apart,
 *    it checks whether `{}`, an object with no keys, is a valid value of the one-key type. It is
 *    valid only when the key is optional, because only an optional key can be left out.
 *    Example: `{}` is a valid `{ note?: string }` but not a valid `{ fix: number }`, which gives
 *    `{ fix: "fix"; note: never }`.
 * 3. `-?` stops optional keys from adding `undefined` to the result.
 *    Example: without it, the previous step would give `{ fix: "fix"; note?: never }`, and reading
 *    `note` would produce `undefined`.
 * 4. `[keyof T]` reads all the results as one union. `never` disappears from a union, so only the
 *    non-optional names remain.
 *    Example: reading `fix` and `note` gives `"fix" | never`, which is `"fix"`.
 * 5. `& string` drops number and symbol keys, since case names are strings.
 *    Example: for `{ 0: number; fix: number }` it keeps `"fix"` and drops `0`.
 */
type RequiredKeys<T> = {
  [Key in keyof T]-?: {} extends Pick<T, Key> ? never : Key;
}[keyof T] &
  string;

/**
 * `never` when an object type has exactly one non-optional key, and some other type otherwise.
 *
 * How it works:
 *
 * 1. An object with no non-optional keys gives `true`.
 *    Example: `NotSingleKey<{}>` is `true`.
 * 2. Otherwise each non-optional key maps to the other non-optional keys.
 *    Example: `{ fix: number }` gives `{ fix: never }`, and `{ a: 1; b: 2 }` gives
 *    `{ a: "b"; b: "a" }`.
 * 3. Reading those values as one union gives `never` only when there was a single key.
 *    Example: `{ fix: never }` gives `never`, and `{ a: "b"; b: "a" }` gives `"a" | "b"`.
 */
type NotSingleKey<T> =
  RequiredKeys<T> extends never
    ? true
    : { [K in RequiredKeys<T>]: Exclude<RequiredKeys<T>, K> }[RequiredKeys<T>];

/**
 * Accepts a `branch()` body only when every result has exactly one non-optional key. On success it
 * is `unknown`, and intersecting the body with `unknown` leaves it unchanged. Otherwise it is a
 * compile error that names the problem.
 *
 * How it works, following the body `n > 0 ? { fix: n } : { report: null }`, which TypeScript types
 * as `{ fix: number; report?: undefined } | { fix?: undefined; report: null }`:
 *
 * 1. `R extends unknown ? NotSingleKey<R> : never` checks each member of the union separately.
 *    This matters because `keyof` on a whole union keeps only the keys every member shares.
 *    Example: the first member gives `never` (only `fix` is non-optional), and so does the second
 *    (only `report` is).
 * 2. The body is accepted when the combined result is `never`.
 *    Example: `never | never` is `never`, so the body above is accepted.
 *    In contrast, `{ fix: number } | { a: 1; b: 2 }` gives `never | "a" | "b"`, which is
 *    `"a" | "b"`, so that body is rejected.
 */
type ValidateBranchResults<R> = (
  R extends unknown ? NotSingleKey<R> : never
) extends never
  ? unknown
  : CodyTypeError<"a branch body must return objects with exactly one key, such as { fix: payload }">;

/**
 * The case record of a `branch()` body's results: each result's non-optional key, mapped to that
 * key's payload. For `{ fix: number; report?: undefined } | { fix?: undefined; report: null }` it is
 * `{ fix: number; report: null }`.
 *
 * How it works, following that union:
 *
 * 1. `[M in R as …]` goes through each member of the union `R`.
 *    Example: `M` is first `{ fix: number; report?: undefined }`, then
 *    `{ fix?: undefined; report: null }`.
 * 2. `as RequiredKeys<M>` names the property after that member's non-optional key.
 *    Example: the first member gives `fix`, and the second gives `report`.
 * 3. `M[RequiredKeys<M> & keyof M]` reads that key's payload. `& keyof M` only tells TypeScript
 *    that the key exists on `M`.
 *    Example: the result is `{ fix: number; report: null }`.
 */
type CasesOf<R> = {
  [M in R as RequiredKeys<M>]: M[RequiredKeys<M> & keyof M];
};

/** A function body marked by `branch()`, which also records the payload type of each case it can choose. */
export interface BranchBody<
  Args extends Value[],
  C extends Record<string, Value>,
> {
  /** Computes the chosen case and its payload from resolved inputs. */
  (...args: Args): Branch<C> | Promise<Branch<C>>;
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [casesType]: C;
}

/**
 * Marks a function body as choosing a branch: each result is an object with exactly one key,
 * the name of the case, whose value is that case's payload. Pass the result to `fn`, then give
 * the call to `match`.
 *
 * Only required keys count, so the result type is the same whether or not
 * `exactOptionalPropertyTypes` is enabled. A body whose result type has any other shape is a
 * compile error. A result that still has another shape at run time is rejected by the `match`.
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
): BranchBody<
  Args,
  CasesOf<R> extends infer C extends Record<string, Value> ? C : never
> {
  return body as never;
}

/** Defines an agent whose prompt is rendered only when its node executes. */
export function agent<Args extends Value[], C extends Record<string, Value>>(
  name: string,
  options: AgentOptions<Args, TBranches<C>>,
): (...inputs: Inputs<Args>) => BranchRef<C>;
export function agent<Args extends Value[], S extends TSchema>(
  name: string,
  options: AgentOptions<Args, S>,
): Node<Args, AsValue<Static<S>>>;
export function agent(
  name: string,
  options: AgentOptions<Value[], TSchema>,
): unknown {
  return addNode(new Agent(name, options));
}

/** Defines a literal command whose synchronous callback runs only with resolved execution inputs. */
export function exec<Args extends Value[]>(
  name: string,
  command: ((...inputs: Args) => ExecOptions) & FixedArgs<Args>,
): Node<Args, CommandResult> {
  return addNode(new Exec(name, command));
}

function addNode<Args extends Value[], Result extends Value>(
  definition: NodeDefinition<Args, Result>,
): Node<Args, Result> {
  return declareTask(definition) as Node<Args, Result>;
}

/** What a case may produce: a value, or the result of a call. */
type CaseOutput = Value | ResultRef<Value>;

/** The value a case produces once the workflow runs. */
type Resolved<O> =
  O extends ResultRef<infer V> ? V : O extends Value ? O : never;

/**
 * Chooses among cases using the result of an earlier call when the workflow runs.
 * The key is either a `BranchRef` (from `branch()` or an agent returning `Type.Branches`),
 * whose case functions receive the chosen case's payload, or a result whose type is a
 * union of string literals, whose case functions take no argument. Every case must be given and
 * no others. Each case runs once, now, to declare its calls; only the selected case's calls run
 * later. Returns the selected case's value.
 *
 * The third argument is reserved for a fallback over wide `string` keys, which
 * are not accepted yet, so it cannot be given.
 *
 * @example
 * ```ts
 * const route = fn("route", (small: boolean): "fast" | "full" => (small ? "fast" : "full"));
 * const result = match(route(true), {
 *   fast: () => smokeTest(),
 *   full: () => fullSuite(),
 * });
 * ```
 */
export function match<
  C extends Record<string, Value>,
  F extends { [K in keyof C]: (payload: ResultRef<C[K]>) => CaseOutput },
>(
  key: BranchRef<C>,
  cases: F & { [K in Exclude<keyof F, keyof C>]: never },
  otherwise?: never,
): ResultRef<{ [K in keyof F]: Resolved<ReturnType<F[K]>> }[keyof F]>;
export function match<
  S extends string,
  F extends { [K in S]: () => CaseOutput },
>(
  key: ResultRef<S> &
    (string extends S
      ? 'a match key must be a union of string literals; annotate the producer\'s return type, such as (): "fast" | "full"'
      : unknown),
  cases: F & { [K in Exclude<keyof F, S>]: never },
  otherwise?: never,
): ResultRef<{ [K in keyof F]: Resolved<ReturnType<F[K]>> }[keyof F]>;
export function match(
  key: ResultRef<Value>,
  cases: Readonly<Record<string, never>>,
  otherwise?: never,
): ResultRef<Value> {
  if (otherwise !== undefined)
    throw new TypeError("match does not accept a fallback case yet");
  return declareMatch("match", key, cases);
}

/**
 * Chooses between two bodies using a boolean result of an earlier call when the workflow runs.
 * Both bodies run once, now, to declare their calls; only the chosen one's calls run later.
 * Write "do nothing" as `() => null`. Returns the chosen body's value.
 *
 * @example
 * ```ts
 * const passed = fn("passed", (score: number) => score >= 50);
 * const message = when(passed(70), () => "ok", () => notify("failed"));
 * ```
 */
export function when<A extends Value, B extends Value>(
  condition: ResultRef<boolean>,
  then: () => A | ResultRef<A>,
  otherwise: () => B | ResultRef<B>,
): ResultRef<A | B> {
  return declareMatch("when", condition, {
    true: then,
    false: otherwise,
  }) as ResultRef<A | B>;
}

/**
 * Defines a reusable recipe for building a task graph. Defining the workflow does
 * not run the recipe; calling `.build()` runs it synchronously with concrete inputs.
 * Every task call made by the recipe appears in the plan. Returning a value or a
 * task result selects the workflow output without dropping any other calls.
 *
 * @example
 * ```ts
 * const double = fn("double", (n: number) => n * 2);
 * const quadruple = workflow("quadruple", (n: number) => double(double(n)));
 * export default quadruple; // Load this module through WorkflowEngine before building.
 * ```
 */
export function workflow<Args extends Value[], Result extends Value>(
  name: string,
  builder: ((...args: Args) => Result | ResultRef<Result>) & FixedArgs<Args>,
): Workflow<Args, Result> {
  const definition: Workflow<Args, Result> = Object.freeze({
    name,
    build(...args: Args): LogicalPlan<Result> {
      const module = registry.getModule(definition);
      if (!module)
        throw new Error(
          "Building a workflow requires its loaded source module",
        );
      args.forEach(validateValue);
      const { graph, tasks } = runBuild(() => builder(...args));
      const inputs = Object.freeze([...args]);
      const logical: LogicalPlan<Result> = Object.freeze({
        module,
        inputs,
        name,
        graph,
        prepare: () => new PhysicalPlan(logical, tasks),
      });
      return logical;
    },
  });
  registry.register(definition);
  return definition;
}
