import { isJsonValue } from "@earendil-works/chord/json";
import type {
  Argument,
  Graph,
  GraphNode,
  MatchNode,
  NodeDefinition,
  ResultRef,
  Subgraph,
  Value,
} from "./index.ts";

/** A task definition associated with its identifier in a plan. */
export interface PlannedTask {
  /** The identifier used by graph nodes to refer to this task. */
  readonly id: string;
  /** The task's display name and executable function. */
  readonly definition: NodeDefinition<never, Value>;
}

/**
 * One lexical region of a workflow build: the top level, or the body of one case of a match.
 * A result created in a region can be used there and in regions nested inside it, never outside.
 */
interface Scope {
  /** The region this one is nested in; undefined for the top level. */
  readonly parent: Scope | undefined;
  /** Nodes declared directly in this region, in declaration order. */
  readonly nodes: GraphNode[];
}

/**
 * Collects the calls made during a single workflow build.
 * Each build has its own context, so even two builds of the same workflow
 * keep their nodes and result references separate.
 */
interface BuildContext {
  /** The number of node IDs handed out so far, across all regions. */
  nodeCount: number;
  /** The region that new calls are currently added to. */
  scope: Scope;
  /** Maps each definition object to its ID so repeated calls share one entry. */
  readonly taskIds: Map<object, string>;
  /** Definitions collected for the plan under construction. */
  readonly tasks: PlannedTask[];
}

/**
 * Identifies the build, region and value that a result reference stands for.
 * Node IDs are local to a build: two builds can both contain `node-1` without
 * their results being interchangeable.
 */
interface ReferenceOwner {
  /** The build in which this reference is valid. */
  readonly context: BuildContext;
  /** The region the reference was created in. */
  readonly scope: Scope;
  /** The argument that using this reference produces. */
  readonly argument: Argument;
}

const referenceOwners = new WeakMap<object, ReferenceOwner>();
let activeBuild: BuildContext | undefined;

/** Returns the build in progress, throwing when called outside a workflow build. */
function requireBuild(): BuildContext {
  if (!activeBuild) throw new Error("Task calls require a workflow build");
  return activeBuild;
}

/** Asserts that a value is a `Value` (JSON-like data) and throws naming the first part that is not. */
export function validateValue(value: unknown): asserts value is Value {
  if (!isJsonValue(value))
    throw new TypeError("Expected a concrete JSON value");
}

/** Returns whether `scope` is `current` or a region that `current` is nested in. */
function encloses(scope: Scope, current: Scope): boolean {
  for (let s: Scope | undefined = current; s; s = s.parent)
    if (s === scope) return true;
  return false;
}

/** Converts a call argument into its planned form: a reference to an earlier result, a case payload binding, or a literal value. */
function encodeArgument(value: unknown, context: BuildContext): Argument {
  if (typeof value === "object" && value !== null) {
    const owner = referenceOwners.get(value);
    if (owner) {
      if (owner.context !== context) {
        throw new Error("Result reference belongs to another workflow build");
      }
      if (!encloses(owner.scope, context.scope)) {
        throw new Error(
          "Result reference was created inside a match case and cannot be used outside it; use the result of the match instead",
        );
      }
      return owner.argument;
    }
  }
  validateValue(value);
  return Object.freeze({ kind: "literal", value });
}

/** Creates the placeholder that stands for the result of a node until the workflow runs. */
function createReference<Result extends Value>(
  context: BuildContext,
  argument: Argument,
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
  referenceOwners.set(placeholder, {
    context,
    scope: context.scope,
    argument,
  });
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

/** Returns a node ID not yet used in the build. */
function nextNodeId(context: BuildContext): string {
  return `node-${++context.nodeCount}`;
}

/**
 * Returns a function that declares one call of `definition` in the current region.
 */
export function declareTask<Args extends Value[], Result extends Value>(
  definition: NodeDefinition<Args, Result>,
): (...inputs: unknown[]) => ResultRef<Result> {
  return (...inputs) => {
    const context = requireBuild();
    const args = inputs.map((input) => encodeArgument(input, context));
    const dependencies = [
      ...new Set(
        args.flatMap((arg) => (arg.kind === "reference" ? [arg.nodeId] : [])),
      ),
    ];
    const id = nextNodeId(context);
    context.scope.nodes.push(
      Object.freeze({
        kind: "task",
        id,
        name: definition.name,
        taskId: registerDefinition(
          definition as NodeDefinition<never, Value>,
          context,
        ),
        arguments: Object.freeze(args),
        dependencies: Object.freeze(dependencies),
      }),
    );
    return createReference<Result>(
      context,
      Object.freeze({ kind: "reference", nodeId: id }),
    );
  };
}

/** Throws when a workflow or case body returned a promise, since bodies must declare calls synchronously. */
export function rejectAsyncOutput(output: unknown): void {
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
 * Declares a choice among case bodies, selected by `key` when the workflow runs.
 * Each body runs once, now, in its own region; `when` supplies boolean keys, `match` the others.
 * Returns a reference to the value of whichever case is selected.
 */
export function declareMatch(
  display: MatchNode["display"],
  key: unknown,
  cases: Readonly<Record<string, (payload: ResultRef<Value>) => unknown>>,
): ResultRef<Value> {
  const context = requireBuild();
  if (typeof cases !== "object" || cases === null)
    throw new TypeError("Match cases must be an object of functions");
  const entries = Object.entries(cases);
  if (!entries.length) throw new Error("A match requires at least one case");
  for (const [name, body] of entries)
    if (typeof body !== "function")
      throw new TypeError(`Match case '${name}' must be a function`);

  const keyArgument = encodeArgument(key, context);
  if (keyArgument.kind === "binding")
    throw new TypeError(
      "A match key cannot be a case payload; pass the payload to a task call and match on its result",
    );
  if (keyArgument.kind !== "reference")
    throw new TypeError(
      "A match key must be the result of a task call; use an ordinary if for values known while building",
    );
  // The ID is taken before the cases run so their bindings can name this match.
  const id = nextNodeId(context);
  const subgraphs: Record<string, Subgraph> = Object.create(null);
  context.scope.nodes.push(
    Object.freeze({
      kind: "match",
      id,
      display,
      key: keyArgument,
      cases: subgraphs,
      dependencies: Object.freeze([keyArgument.nodeId]),
    }),
  );
  const outer = context.scope;
  for (const [name, body] of entries) {
    const scope: Scope = { parent: outer, nodes: [] };
    context.scope = scope;
    try {
      const payload = createReference<Value>(
        context,
        Object.freeze({ kind: "binding", matchId: id }),
      );
      const result = body(payload);
      rejectAsyncOutput(result);
      if (result === undefined)
        throw new TypeError(
          `Match case '${name}' returned undefined; return a value, a result, or null`,
        );
      subgraphs[name] = Object.freeze({
        nodes: Object.freeze(scope.nodes),
        output: encodeArgument(result, context),
      });
    } finally {
      context.scope = outer;
    }
  }
  Object.freeze(subgraphs);
  return createReference(
    context,
    Object.freeze({ kind: "reference", nodeId: id }),
  );
}

/**
 * Runs a workflow builder with a fresh build context.
 * Returns the graph of every call the builder declared, with its return value as the output,
 * and the task definitions those calls use.
 */
export function runBuild(builder: () => unknown): {
  graph: Graph;
  tasks: readonly PlannedTask[];
} {
  const root: Scope = { parent: undefined, nodes: [] };
  const context: BuildContext = {
    nodeCount: 0,
    scope: root,
    taskIds: new Map(),
    tasks: [],
  };
  const previousBuild = activeBuild;
  activeBuild = context;
  try {
    const output = builder();
    rejectAsyncOutput(output);
    const graph = Object.freeze({
      nodes: Object.freeze(root.nodes),
      output: encodeArgument(output, context),
    });
    return { graph, tasks: Object.freeze(context.tasks) };
  } finally {
    activeBuild = previousBuild;
  }
}
