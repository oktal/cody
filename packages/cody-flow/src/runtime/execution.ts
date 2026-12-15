import envPaths from "env-paths";
import type { WriteStream } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";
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
  private readonly log: ExecutionLog;

  constructor(
    plan: PhysicalPlan<Result>,
    durable: DurableRun<Result>,
    cancellation: AbortController,
  ) {
    this.plan = plan;
    this.durable = durable;
    this.cancellation = cancellation;
    this.log = new ExecutionLog(durable.runId, plan);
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
    const { display, cwd } = this.durable;
    try {
      const logPath = await this.log.start();
      if (logPath) await display.start(logPath, cwd);
      const result = await this.execute();
      await this.log.finish("completed");
      return result;
    } catch (error) {
      await this.log.finish(signal?.aborted ? "cancelled" : "failed");
      throw error;
    } finally {
      signal?.removeEventListener("abort", onCancel);
      await display.finish();
    }
  }

  private async execute(): Promise<Result> {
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
  }

  private emit(event: RunEvent): void {
    this.log.record(event);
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

/** A private progress log for one workflow run. Logging failures do not change the run's outcome. */
class ExecutionLog {
  private readonly path: string;
  private readonly plan: PhysicalPlan<Value>;
  private stream: WriteStream | undefined;

  constructor(runId: string, plan: PhysicalPlan<Value>) {
    this.path = join(
      envPaths("cody", { suffix: "" }).log,
      "workflows",
      `${runId}.log`,
    );
    this.plan = plan;
  }

  /** Opens the log and returns its path, or undefined if logging is unavailable. */
  async start(): Promise<string | undefined> {
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const file = await open(this.path, "wx", 0o600);
      this.stream = file.createWriteStream();
      this.stream.on("error", (error) =>
        console.warn("Workflow log write failed", error),
      );
      this.writeLine(`run.started ${this.plan.logical.name}`);
      return this.path;
    } catch (error) {
      console.warn("Could not open workflow log", error);
      return undefined;
    }
  }

  /** Records task and branch names, never inputs, results or error messages. */
  record(event: RunEvent): void {
    if (event.kind === "run.completed" || event.kind === "run.failed") return;
    const node = this.plan.byId.get(event.nodeId);
    const name =
      "case" in event ? event.case : node?.kind === "task" ? node.name : "";
    this.writeLine(`${event.kind} ${event.nodeId} ${name}`);
  }

  /** Writes the final outcome even when cancellation or an error bypasses normal run events. */
  async finish(outcome: "completed" | "cancelled" | "failed"): Promise<void> {
    if (!this.stream) return;
    this.writeLine(`run.${outcome}`);
    await finished(this.stream.end()).catch((error) =>
      console.warn("Could not close workflow log", error),
    );
  }

  private writeLine(text: string): void {
    this.stream?.write(
      `${new Date().toISOString()} ${text.replace(/\p{Cc}/gu, " ")}\n`,
    );
  }
}
