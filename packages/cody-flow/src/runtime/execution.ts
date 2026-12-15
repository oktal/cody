import type { Value } from "#dsl/types";
import type { MatchNode } from "#graph/types";
import { DurableRun } from "./durable.ts";
import type { PhysicalPlan } from "./prepare.ts";
import { schedule, type Selection } from "./scheduler.ts";
import type {
  PhysicalTask,
  RunEvent,
  RunEventListener,
  RunOptions,
} from "./types.ts";

/** Coordinates one graph run, including cancellation and progress delivery. */
export class Execution<Result extends Value> {
  private readonly plan: PhysicalPlan<Result>;
  private readonly durable: DurableRun<Result>;
  private readonly cancellation: AbortController;
  private listener: RunEventListener | undefined;

  constructor(
    plan: PhysicalPlan<Result>,
    durable: DurableRun<Result>,
    cancellation: AbortController,
  ) {
    this.plan = plan;
    this.durable = durable;
    this.cancellation = cancellation;
  }

  /**
   * Executes ready nodes and records the completed workflow output.
   * Returns that output, or rejects when execution cannot complete.
   * `onEvent` is told of progress after each step is saved; if it throws, the error is logged and the run continues.
   */
  async run({ signal, onEvent }: RunOptions = {}): Promise<Result> {
    this.listener = onEvent;
    const onCancel = () => this.cancellation.abort(signal?.reason);
    signal?.addEventListener("abort", onCancel, { once: true });
    if (signal?.aborted) onCancel();
    try {
      const result = await schedule(this.plan, this.cancellation.signal, {
        execute: (node, inputs) => this.executeNode(node, inputs),
        decide: (node, chosen) => this.decide(node, chosen),
        skipped: (nodeId, name) =>
          this.emit({ kind: "branch.skipped", nodeId, case: name }),
        cancel: async (error, running) => {
          this.cancellation.abort(error);
          await this.durable.cancelActiveNodes(running);
        },
      });
      this.cancellation.signal.throwIfAborted();
      await this.durable.recordCompletion(result);
      this.emit({ kind: "run.completed" });
      this.cancellation.signal.throwIfAborted();
      await this.durable.closeFiles();
      return result;
    } finally {
      signal?.removeEventListener("abort", onCancel);
    }
  }

  /** Delivers an event to the listener. A listener that throws cannot affect the run. */
  private emit(event: RunEvent): void {
    try {
      this.listener?.(event);
    } catch (error) {
      console.warn(`Workflow event listener failed on ${event.kind}:`, error);
    }
  }

  private async decide(
    node: MatchNode,
    chosen: Selection | string,
  ): Promise<Selection> {
    if (typeof chosen === "string") return this.failRun(node.id, chosen, true);
    await this.durable.recordSelection(node.id, chosen.case);
    this.emit({ kind: "branch.selected", nodeId: node.id, case: chosen.case });
    return chosen;
  }

  private async failRun(
    nodeId: string,
    message: string,
    rejection = false,
  ): Promise<never> {
    await this.durable.recordFailure(nodeId, message, rejection);
    this.emit({ kind: "run.failed", nodeId, message });
    throw new Error(message);
  }

  /**
   * Creates and executes a durable task with the node's resolved inputs.
   * Returns its accepted result, or records its failure and rejects.
   */
  private async executeNode(
    node: PhysicalTask,
    inputs: Value[],
  ): Promise<Value> {
    const taskId = await this.durable.submit(node.id, inputs);
    this.emit({ kind: "task.started", nodeId: node.id });
    const settled = await this.durable.waitForTask(taskId, node.id);
    const outcome = settled.state.outcome;
    if (outcome.status !== "completed") {
      const message =
        "error" in outcome && outcome.error
          ? outcome.error.message
          : `Workflow task ${node.id} ${outcome.status}`;
      this.emit({ kind: "task.failed", nodeId: node.id, message });
      return this.failRun(node.id, message);
    }
    this.emit({ kind: "task.completed", nodeId: node.id });
    return outcome.result;
  }
}
