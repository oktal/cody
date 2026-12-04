import {
  createRegistry,
  defineExtension,
  defineTask,
  type Registry,
} from "@earendil-works/pi-durable";
import { isJsonValue } from "@earendil-works/chord/json";
import type { Static, TSchema } from "typebox";
import { registry } from "./registry.ts";
import type { TaskCheckpoint } from "./execution.ts";

export { WorkflowEngine } from "./engine.ts";
export type { WorkflowEngineOptions, WorkflowSource } from "./engine.ts";

/** Concrete data passed into a workflow or exchanged between its tasks. */
export type Value = string | number | boolean | null | readonly Value[] | { readonly [key: string]: Value };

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
  /** Cancellation signal for this execution, when provided. */
  readonly signal: AbortSignal | undefined;
}

/** Reusable work that executes with concrete inputs. */
export interface NodeDefinition<Args extends Value[], Result extends Value> {
  /** Display name shared by calls to this definition. */
  readonly name: string;
  /** Executes one call with resolved inputs. */
  execute(context: ExecutionContext, ...inputs: Args): Result | Promise<Result>;
}

/** A callable that adds a graph node and returns a reference to its eventual result. */
export type Node<Args extends Value[], Result extends Value> = (...inputs: Inputs<Args>) => ResultRef<Result>;

/** Instructions and return contract of an agent-backed node. */
export interface AgentOptions<Args extends Value[], S extends TSchema> {
  /** Instructions shared by calls to this agent. */
  readonly systemPrompt: string;
  /** Builds the task message from resolved arguments. */
  readonly prompt: ((...inputs: Args) => string) & FixedArgs<Args>;
  /** Schema of the value supplied to downstream nodes. */
  readonly returns: S;
}

/** A node definition backed by a TypeScript function. */
class Function<Args extends Value[], Result extends Value> implements NodeDefinition<Args, Result> {
  readonly name: string;
  private readonly body: (...inputs: Args) => Result | Promise<Result>;

  constructor(name: string, body: (...inputs: Args) => Result | Promise<Result>) {
    this.name = name;
    this.body = body;
  }

  execute(_context: ExecutionContext, ...inputs: Args) {
    return this.body(...inputs);
  }
}

/** A node definition backed by a prompted agent. */
class Agent<Args extends Value[], S extends TSchema> implements NodeDefinition<Args, Static<S> & Value> {
  readonly name: string;
  readonly options: AgentOptions<Args, S>;

  constructor(name: string, options: AgentOptions<Args, S>) {
    this.name = name;
    this.options = Object.freeze({ ...options });
  }

  execute(_context: ExecutionContext, ..._inputs: Args): Static<S> & Value {
    throw new Error(`Agent node '${this.name}' cannot execute yet`);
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
export interface PlannedTask {
  /** The identifier used by graph nodes to refer to this task. */
  readonly id: string;
  /** The task's display name and executable function. */
  readonly definition: NodeDefinition<never, Value>;
}

/**
 * A workflow plan containing the information needed for execution.
 * The graph is paired with executable tasks, source, and original inputs.
 */
export interface PhysicalPlan<Result extends Value> {
  /** The name declared by the workflow definition. */
  readonly name: string;
  /** The task graph selected for execution. */
  readonly graph: Graph;
  /** The executable definitions referenced by the graph. */
  readonly tasks: readonly PlannedTask[];
  /** The durable task definitions registered by graph node ID. */
  readonly registry: Registry;
  /** The source module from which the workflow was loaded. */
  readonly module: WorkflowModule;
  /** The concrete inputs supplied when the graph was built. */
  readonly inputs: readonly Value[];
  /** The builder's output value or reference to a task result. */
  readonly output: ResultRef<Result> | Result;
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
  if (!isJsonValue(value)) throw new TypeError("Expected a concrete JSON value");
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
 * Defines the durable work for one graph node.
 * Returns a task definition that accepts the node's resolved arguments.
 */
function defineDurableTask(
  id: string,
  definition: NodeDefinition<Value[], Value>,
) {
  return defineTask<Value[], TaskCheckpoint, Value>({
    name: id,
    version: 1,
    initial: () => ({ phase: "run", attempted: false }),
    phases: {
      run: async (call, runtime, context) => {
        // A recorded attempt without an accepted outcome must not run again.
        if (call.state.checkpoint.attempted) {
          await runtime.commit(
            () => ({
              status: "sleeping",
              checkpoint: { phase: "run", attempted: true },
              signals: [{ signal: "flow.task.interrupted", key: String(call.id) }],
            }),
            context,
          );
          return;
        }
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: { phase: "run", attempted: true },
          }),
          context,
        );
        let result: Value;
        try {
          result = await definition.execute({ signal: context.abortSignal }, ...call.input);
          validateValue(result);
        } catch (error) {
          if (context.abortSignal?.aborted) throw error;
          await runtime.commit(
            () => ({
              status: "terminal",
              outcome: {
                status: "failed",
                error: {
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              },
            }),
            context,
          );
          return;
        }
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result },
          }),
          context,
        );
      },
    },
    abort: async (_call, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context,
      );
    },
  });
}

/**
 * Registers durable task definitions for a built graph.
 * Returns a physical plan containing the registry and workflow source.
 */
function preparePhysicalPlan<Result extends Value>(
  plan: Omit<PhysicalPlan<Result>, "registry" | "module">,
  module: WorkflowModule,
): PhysicalPlan<Result> {
  const durableRegistry = createRegistry();
  const definitions = new Map(
    plan.tasks.map((task) => [task.id, task.definition]),
  );
  const tasks = plan.graph.nodes.map((node) =>
    defineDurableTask(node.id, definitions.get(node.taskId)!),
  );
  durableRegistry.install(defineExtension({ name: plan.name, tasks }));
  return Object.freeze({ ...plan, registry: durableRegistry, module });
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
      if (!module) throw new Error("Building a workflow requires its loaded source module");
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
        return Object.freeze({
          module,
          inputs,
          name,
          graph,
          prepare: () =>
            preparePhysicalPlan({ name, graph, tasks, inputs, output }, module),
        });
      } finally {
        activeBuild = previousBuild;
      }
    },
  });
  registry.register(definition);
  return definition;
}
