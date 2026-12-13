import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import { isJsonValue } from "@earendil-works/chord/json";
import type { Static, TSchema } from "typebox";
import { inheritedExtensionArgs } from "./extension-args.ts";
import { registry } from "./registry.ts";
import type {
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
  implements NodeDefinition<Args, Static<S> & Value>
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
  ): Promise<Static<S> & Value> {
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
    };

/**
 * One planned call to a task in the workflow graph.
 * Calling the same task twice creates two nodes, even with identical inputs.
 * Using one call’s result in multiple places does not create another node for that call.
 */
export interface TaskNode {
  /** The declared display name of the invoked task; names need not be unique. */
  readonly name: string;
  /** Identifies this particular call within the graph. */
  readonly id: string;
  /** Identifies the reusable task definition in this plan. */
  readonly taskId: string;
  /** Inputs in parameter order, including repeated references to the same result. */
  readonly arguments: readonly Argument[];
  /** Calls whose results are required. Using one result twice adds only one dependency. */
  readonly dependencies: readonly string[];
}

/**
 * The complete plan of task calls for one workflow build.
 * Each node represents one call, even when several calls use the same function.
 * An edge means one call needs another’s result. If two calls need the same result,
 * both depend on the same node. Calls remain in the graph even if their results are unused.
 */
export interface Graph {
  /** All declared calls, including those whose results the workflow does not return. */
  readonly nodes: readonly TaskNode[];
  /** The selected workflow output, encoded as a literal or a producing call's ID. */
  readonly output: Argument;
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

/** A task definition associated with its identifier in a plan. */
interface PlannedTask {
  /** The identifier used by graph nodes to refer to this task. */
  readonly id: string;
  /** The task's display name and executable function. */
  readonly definition: NodeDefinition<never, Value>;
}

/** One planned call bound to its executable definition. */
export interface PhysicalNode extends TaskNode {
  /** The reusable work invoked by this call. */
  readonly definition: NodeDefinition<never, Value>;
}

/** A bound workflow graph with scheduling indexes prepared before execution. */
export class PhysicalPlan<Result extends Value> {
  /** The source, inputs, and graph selected for execution. */
  readonly logical: LogicalPlan<Result>;
  /** Calls bound to their executable definitions, in declaration order. */
  readonly nodes: readonly PhysicalNode[];
  /** Calls with no dependencies, ready when execution starts. */
  readonly roots: readonly PhysicalNode[];
  /** Direct consumers of each call's result, indexed by producing call ID. */
  readonly dependents: ReadonlyMap<string, readonly PhysicalNode[]>;

  constructor(logical: LogicalPlan<Result>, tasks: readonly PlannedTask[]) {
    this.logical = logical;
    const definitions = new Map(
      tasks.map((task) => [task.id, task.definition]),
    );
    this.nodes = Object.freeze(
      logical.graph.nodes.map((node) =>
        Object.freeze({ ...node, definition: definitions.get(node.taskId)! }),
      ),
    );
    this.roots = Object.freeze(
      this.nodes.filter((node) => !node.dependencies.length),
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
    Object.freeze(this);
  }

  /** Executes this prepared graph and returns its selected output. */
  execute(
    engine: Pick<WorkflowEngine, "run">,
    options: { signal?: AbortSignal } = {},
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
 * Collects the task calls made during a single workflow build.
 * Each build has its own context, so even two builds of the same workflow
 * keep their nodes and result references separate.
 */
interface BuildContext {
  /** Calls collected so far, in declaration order rather than execution order. */
  readonly nodes: TaskNode[];
  /** Maps each definition object to its ID so repeated calls share one entry. */
  readonly taskIds: Map<object, string>;
  /** Definitions collected for the plan under construction. */
  readonly tasks: {
    /** ID assigned when the definition is first used in this build. */
    id: string;
    /** The definition shared by calls with this task ID. */
    definition: NodeDefinition<never, Value>;
  }[];
}

/**
 * Identifies the build and node that produced a result reference.
 * Node IDs are local to a build: two builds can both contain `node-1` without
 * their results being interchangeable.
 */
interface ReferenceOwner {
  /** The build in which this reference is valid. */
  readonly context: BuildContext;
  /** The call within that build whose result the reference denotes. */
  readonly nodeId: string;
}

const referenceOwners = new WeakMap<object, ReferenceOwner>();
let activeBuild: BuildContext | undefined;

function requireBuild(): BuildContext {
  if (!activeBuild) throw new Error("Task calls require a workflow build");
  return activeBuild;
}

function validateValue(value: unknown): asserts value is Value {
  if (!isJsonValue(value))
    throw new TypeError("Expected a concrete JSON value");
}

function encodeArgument(value: unknown, context: BuildContext): Argument {
  if (typeof value === "object" && value !== null) {
    const owner = referenceOwners.get(value);
    if (owner) {
      if (owner.context !== context) {
        throw new Error("Result reference belongs to another workflow build");
      }
      return Object.freeze({
        kind: "reference",
        nodeId: owner.nodeId,
      });
    }
  }
  validateValue(value);
  return Object.freeze({ kind: "literal", value });
}

function createReference<Result extends Value>(
  context: BuildContext,
  nodeId: string,
): ResultRef<Result> {
  // During planning, this object is a placeholder for the value the node will produce.
  // Converting it to a string or number would use it before that value is available.
  const placeholder = Object.freeze(
    Object.create(null, {
      [Symbol.toPrimitive]: {
        value() {
          throw new TypeError("A result reference is not a concrete value");
        },
      },
    }),
  ) as ResultRef<Result>;
  referenceOwners.set(placeholder, { context, nodeId });
  return placeholder;
}

function registerDefinition(
  definition: NodeDefinition<never, Value>,
  context: BuildContext,
): string {
  const existingId = context.taskIds.get(definition);
  if (existingId) return existingId;
  const id = `task-${context.tasks.length + 1}`;
  context.taskIds.set(definition, id);
  context.tasks.push(Object.freeze({ id, definition }));
  return id;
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
export function fn<Args extends Value[], Result extends Value>(
  name: string,
  body: ((...args: Args) => Result | Promise<Result>) & FixedArgs<Args>,
): Node<Args, Result> {
  return addNode(new Function(name, body));
}

/** Defines an agent whose prompt is rendered only when its node executes. */
export function agent<Args extends Value[], S extends TSchema>(
  name: string,
  options: AgentOptions<Args, S>,
): Node<Args, Static<S> & Value> {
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
  return (...inputs) => {
    const context = requireBuild();
    const args = inputs.map((input) => encodeArgument(input, context));
    const dependencies = [
      ...new Set(
        args.flatMap((arg) => (arg.kind === "reference" ? [arg.nodeId] : [])),
      ),
    ];
    const id = `node-${context.nodes.length + 1}`;
    context.nodes.push(
      Object.freeze({
        id,
        name: definition.name,
        taskId: registerDefinition(definition, context),
        arguments: Object.freeze(args),
        dependencies: Object.freeze(dependencies),
      }),
    );
    return createReference<Result>(context, id);
  };
}

function rejectAsyncOutput(output: unknown): void {
  if (
    output !== null &&
    (typeof output === "object" || typeof output === "function") &&
    "then" in output &&
    typeof output.then === "function"
  ) {
    // A rejected builder promise must not surface as a second, unhandled error.
    void Promise.resolve(output).catch(() => {});
    throw new TypeError("Workflow builders must be synchronous");
  }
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
      const context: BuildContext = {
        nodes: [],
        taskIds: new Map(),
        tasks: [],
      };
      const previousBuild = activeBuild;
      activeBuild = context;
      try {
        const output = builder(...args);
        rejectAsyncOutput(output);
        const encodedOutput = encodeArgument(output, context);
        const graph = Object.freeze({
          nodes: Object.freeze(context.nodes),
          output: encodedOutput,
        });
        const tasks = Object.freeze(context.tasks);
        const inputs = Object.freeze([...args]);
        const logical: LogicalPlan<Result> = Object.freeze({
          module,
          inputs,
          name,
          graph,
          prepare: () => new PhysicalPlan(logical, tasks),
        });
        return logical;
      } finally {
        activeBuild = previousBuild;
      }
    },
  });
  registry.register(definition);
  return definition;
}
