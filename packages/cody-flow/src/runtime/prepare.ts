import type { Value } from "#dsl/types";
import { graphNodes } from "#graph/traversal";
import type { GraphNode, LogicalPlan } from "#graph/types";
import type { CaseScope, PhysicalNode } from "./types.ts";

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

  constructor(logical: LogicalPlan<Result>) {
    this.logical = logical;
    const definitions = new Map(
      logical.tasks.map((task) => [task.id, task.definition]),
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
}

/** Binds the exact logical plan to task definitions and indexes calls without rebuilding it. */
export function prepare<Result extends Value>(
  logical: LogicalPlan<Result>,
): PhysicalPlan<Result> {
  return new PhysicalPlan(logical);
}
