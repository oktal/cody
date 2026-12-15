import type { Value } from "#dsl/types";
import type { LogicalPlan, MatchNode, TaskNode } from "#graph/types";
import type { NodeDefinition } from "#nodes/types";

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
 * Receives progress synchronously as a workflow runs. Task and run events follow their
 * durable state changes. Branch notifications follow the saved selection. A listener
 * that throws is logged and does not affect the run.
 */
export type RunEventListener = (event: RunEvent) => void;

/** Options shared by the ways of running a plan. */
export interface RunOptions {
  /** Cancels the run when aborted. */
  readonly signal?: AbortSignal;
  /** Receives progress events. */
  readonly onEvent?: RunEventListener;
}

/**
 * A loaded workflow that builds plans from its source and known inputs.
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
