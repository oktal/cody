/** Concrete data passed into a workflow or exchanged between its tasks. */
export type Value = string | number | boolean | null;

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

/**
 * Describes the work a task performs when given concrete inputs.
 * Calling the same task twice creates two graph nodes that share this definition.
 */
export interface TaskDefinition<Args extends Value[], Result extends Value> {
  /** Display name shared by every call to this task; it need not be unique. */
  readonly name: string;
  /** Work to perform with resolved arguments. Building the graph does not call it. */
  readonly body: (...args: Args) => Result | Promise<Result>;
}

/**
 * The callable form of a task used to build workflows.
 * Calling it records the arguments and returns a reference to the future result;
 * it does not run the underlying function.
 */
export interface Task<Args extends Value[], Result extends Value> {
  /** Records one call and returns a reference to its eventual result. */
  (...args: Inputs<Args>): ResultRef<Result>;
  /** The task’s display name and the function that performs its work. */
  readonly definition: TaskDefinition<Args, Result>;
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
 * The result of building a workflow for a particular set of inputs.
 * Its graph can be inspected without executing any code from the task bodies.
 * The plan also retains those bodies so each node can be matched to the work it describes.
 */
export interface Plan<Result extends Value> {
  /** Name of the workflow that produced this plan. */
  readonly name: string;
  /** The calls and dependencies available for inspection without running any tasks. */
  readonly graph: Graph;
  /** Definitions used by this plan, listed once even if called repeatedly. */
  readonly tasks: readonly {
    /** The build-local ID used by calls to this definition. */
    readonly id: string;
    /** The task to run after a call's arguments are resolved. */
    readonly definition: TaskDefinition<never, Value>;
  }[];
  /** The builder's typed return value; a reference here is not a completed result. */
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
  readonly build: (...args: Args) => Plan<Result>;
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
    definition: TaskDefinition<never, Value>;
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
  if (
    value !== null &&
    typeof value !== "string" &&
    typeof value !== "boolean" &&
    !(typeof value === "number" && Number.isFinite(value))
  ) {
    throw new TypeError("Expected a string, finite number, boolean, or null");
  }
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
  definition: TaskDefinition<never, Value>,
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
 * const trim = task("trim", (text: string) => text.trim());
 * const length = task("length", (text: string) => text.length);
 * const measure = workflow("measure", (text: string) => {
 *   const trimmed = trim(text); // A placeholder, not the trimmed string.
 *   return length(trimmed);     // At execution, length receives the actual string.
 * });
 * ```
 */
export function task<Args extends Value[], Result extends Value>(
  name: string,
  body: ((...args: Args) => Result | Promise<Result>) & FixedArgs<Args>,
): Task<Args, Result> {
  const definition = Object.freeze({ name, body });
  const createNode = (...inputs: Inputs<Args>): ResultRef<Result> => {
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
        taskId: registerDefinition(definition, context),
        arguments: Object.freeze(args),
        dependencies: Object.freeze(dependencies),
      }),
    );
    return createReference<Result>(context, id);
  };
  return Object.freeze(Object.assign(createNode, { definition }));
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
 * const double = task("double", (n: number) => n * 2);
 * const quadruple = workflow("quadruple", (n: number) => double(double(n)));
 * const plan = quadruple.build(3);
 * ```
 */
export function workflow<Args extends Value[], Result extends Value>(
  name: string,
  builder: ((...args: Args) => Result | ResultRef<Result>) & FixedArgs<Args>,
): Workflow<Args, Result> {
  return Object.freeze({
    name,
    build(...args: Args): Plan<Result> {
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
        return Object.freeze({
          name,
          graph: Object.freeze({
            nodes: Object.freeze(context.nodes),
            output: encodedOutput,
          }),
          tasks: Object.freeze(context.tasks),
          output,
        });
      } finally {
        activeBuild = previousBuild;
      }
    },
  });
}
