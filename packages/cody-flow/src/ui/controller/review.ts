import type { LogicalPlan } from "#graph/types";
import type { Value } from "#dsl/types";
import type { WorkflowEngine } from "#runtime/engine";
import { prepare } from "#runtime/prepare";
import type { RunOptions } from "#runtime/types";

/** Manages the single workflow plan currently awaiting approval. */
export class ReviewController {
  /** The plan eligible for approval, if any. */
  private pending: LogicalPlan<Value> | undefined;

  /** The executor for approved plans. */
  private readonly engine: Pick<WorkflowEngine, "run">;

  constructor(engine: Pick<WorkflowEngine, "run">) {
    this.engine = engine;
  }

  /** Replaces any pending plan with the one now under review. */
  review(plan: LogicalPlan<Value>): void {
    this.pending = plan;
  }

  /** Revokes pending approval when a draft is edited or dismissed. */
  invalidate(): void {
    this.pending = undefined;
  }

  /** Runs the displayed plan and returns its output. Stale or repeated approvals reject. */
  async approve<Result extends Value>(
    plan: LogicalPlan<Result>,
    options: RunOptions = {},
  ): Promise<Result> {
    if (this.pending !== plan) throw new Error("Plan is not awaiting approval");
    this.pending = undefined;
    return this.engine.run(prepare(plan), options);
  }
}
