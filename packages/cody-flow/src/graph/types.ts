import type { Output, Value } from "#dsl/types";
import type { NodeDefinition } from "#nodes/types";

declare const resultReference: unique symbol;

/** An internal reference to the result of a graph call or to a case payload. */
export interface ResultRef<T extends Value> extends Output<T> {
  /** Distinguishes references issued by graph construction from the authoring contract. */
  readonly [resultReference]: true;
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

/** The TypeScript module that defines a workflow. */
export interface WorkflowModule {
  /** The source text evaluated when the workflow was loaded. */
  readonly source: string;
  /** The real or synthetic filename used to resolve imports. */
  readonly filename: string;
  /** The saved source before patches; absent when the source is unpatched. */
  readonly original?: string;
}

/** A task definition associated with its identifier in a plan. */
export interface PlannedTask {
  /** The identifier used by graph nodes to refer to this task. */
  readonly id: string;
  /** The task's display name and executable function. */
  readonly definition: NodeDefinition<never, Value>;
}

declare const planResult: unique symbol;

/** The calls, bindings, and source selected by one workflow build. */
export interface LogicalPlan<Result extends Value> {
  /** The exact entry source and filename from which this workflow was loaded. */
  readonly module: WorkflowModule;
  /** Concrete workflow arguments in parameter order. */
  readonly inputs: readonly Value[];
  /** The name declared by the workflow definition. */
  readonly name: string;
  /** The task calls, their dependencies, and the selected output. */
  readonly graph: Graph;
  /** The reusable task definitions referred to by calls in this plan. */
  readonly tasks: readonly PlannedTask[];
  /** Carries the eventual output type for TypeScript without storing a result. */
  readonly [planResult]?: Result;
}
