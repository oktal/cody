import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTask,
  type Conversation,
  type Extension,
  type Harness,
  type Registry,
  type Task as DurableTask,
  type TaskId,
} from "@earendil-works/pi-durable";
import { copyJson } from "@earendil-works/chord/json";
import { randomUUID } from "node:crypto";
import type { PhysicalPlan, TaskNode, Value } from "./index.ts";

/** The persisted execution progress of one workflow task call. */
export interface TaskCheckpoint {
  /** The durable phase responsible for executing the call. */
  readonly phase: "run";
  /** Whether an attempt was recorded before invoking the task body. */
  readonly attempted: boolean;
}

/** Executes one physical plan and records its progress in a durable conversation. */
export class Execution<Result extends Value> implements Disposable {
  /** The physical plan selected for this run. */
  private readonly plan: PhysicalPlan<Result>;
  /** The shared Harness that executes durable task instances. */
  private readonly harness: Harness;
  /** The shared registry containing active runs' task definitions. */
  private readonly registry: Registry;
  /** The unique identity of this run. */
  private readonly runId = randomUUID();
  /** Durable definitions indexed by their graph node IDs. */
  private readonly tasks: Map<
    string,
    DurableTask<Value[], TaskCheckpoint, Value, object>
  >;
  /** The task registrations owned by this run. */
  private readonly extension: Extension;
  /** The conversation initialized by the factory for this run. */
  private conversation!: Conversation;
  /** Graph nodes that have not produced accepted results. */
  private readonly pending: Map<string, TaskNode>;
  /** Accepted results indexed by graph node ID. */
  private readonly results = new Map<string, Value>();

  private constructor(
    plan: PhysicalPlan<Result>,
    harness: Harness,
    registry: Registry,
  ) {
    this.plan = plan;
    this.harness = harness;
    this.registry = registry;
    this.pending = new Map(plan.graph.nodes.map((node) => [node.id, node]));
    this.tasks = new Map(
      plan.graph.nodes.map((node) => {
        const task = plan.registry.snapshot().task(node.id) as DurableTask<
          Value[],
          TaskCheckpoint,
          Value,
          object
        >;
        return [
          node.id,
          defineTask({
            ...task.definition,
            name: `${this.runId}:${node.id}`,
          }),
        ] as const;
      }),
    );
    this.extension = defineExtension({
      name: this.runId,
      tasks: [...this.tasks.values()],
    });
  }

  /**
   * Registers the run's tasks and creates its durable conversation.
   * Returns an execution ready to run the physical plan.
   */
  static async create<Result extends Value>(
    plan: PhysicalPlan<Result>,
    harness: Harness,
    registry: Registry,
  ): Promise<Execution<Result>> {
    const execution = new Execution(plan, harness, registry);
    execution.registerTasks();
    try {
      execution.conversation = await execution.createConversation();
      return execution;
    } catch (error) {
      execution[Symbol.dispose]();
      throw error;
    }
  }

  /**
   * Executes ready nodes and records the completed workflow output.
   * Returns that output, or rejects when execution cannot complete.
   */
  async run(): Promise<Result> {
    while (this.pending.size) {
      const node = this.nextReadyNode();
      const result = await this.executeNode(node);
      this.results.set(node.id, result);
      this.pending.delete(node.id);
    }
    return this.complete();
  }

  /** Installs this run's task definitions in the shared registry. */
  private registerTasks(): void {
    this.registry.install(this.extension);
  }

  /** Removes this run's task definitions from the shared registry. */
  [Symbol.dispose](): void {
    this.registry.uninstall(this.extension);
  }

  /**
   * Creates a conversation containing the run's source, graph, inputs, and bindings.
   * Returns the conversation after that initial state is persisted.
   */
  private createConversation(): Promise<Conversation> {
    const plan = this.plan;
    return this.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          await tx.appendEntry(conversationId, {
            kind: "flow.run.started",
            data: copyJson({
              runId: this.runId,
              name: plan.name,
              module: { ...plan.module },
              inputs: [...plan.inputs],
              graph: {
                nodes: plan.graph.nodes.map((node) => ({
                  ...node,
                  arguments: node.arguments.map((argument) => ({
                    ...argument,
                  })),
                  dependencies: [...node.dependencies],
                })),
                output: { ...plan.graph.output },
              },
              bindings: [...this.tasks].map(([nodeId, task]) => ({
                nodeId,
                name: task.definition.name,
                version: task.definition.version,
              })),
            }),
          });
        },
      },
      BACKGROUND_CONTEXT,
    );
  }

  /** Returns a pending node whose dependencies have accepted results. */
  private nextReadyNode(): TaskNode {
    const node = [...this.pending.values()].find((node) =>
      node.dependencies.every((id) => this.results.has(id)),
    );
    if (!node) throw new Error("Workflow graph has no ready task");
    return node;
  }

  /**
   * Creates and executes a durable task with the node's resolved inputs.
   * Returns its accepted result, or records its failure and rejects.
   */
  private async executeNode(node: TaskNode): Promise<Value> {
    const inputs = node.arguments.map((argument) =>
      argument.kind === "literal"
        ? argument.value
        : this.results.get(argument.nodeId)!,
    );
    const taskId = await this.conversation.commit(async (tx) => {
      const taskId = await tx.createTask(this.tasks.get(node.id)!, inputs, {
        ownership: { kind: "conversation" },
      });
      await tx.appendEntry(this.conversation.id, {
        kind: "flow.task.created",
        data: { runId: this.runId, nodeId: node.id, taskId },
      });
      return taskId;
    }, BACKGROUND_CONTEXT);
    const settled = await this.waitForTask(taskId, node.id);
    const outcome = settled.state.outcome;
    if (outcome.status !== "completed") {
      const message =
        "error" in outcome && outcome.error
          ? outcome.error.message
          : `Workflow task ${node.id} ${outcome.status}`;
      await this.conversation.commit(
        (tx) =>
          tx.appendEntry(this.conversation.id, {
            kind: "flow.run.failed",
            data: { runId: this.runId, nodeId: node.id, message },
          }),
        BACKGROUND_CONTEXT,
      );
      throw new Error(message);
    }
    return outcome.result;
  }

  /** Records successful completion and returns the workflow's selected output. */
  private async complete(): Promise<Result> {
    const output =
      this.plan.graph.output.kind === "literal"
        ? this.plan.graph.output.value
        : this.results.get(this.plan.graph.output.nodeId)!;
    await this.conversation.commit(
      (tx) =>
        tx.appendEntry(this.conversation.id, {
          kind: "flow.run.completed",
          data: copyJson({ runId: this.runId, output }),
        }),
      BACKGROUND_CONTEXT,
    );
    return output as Result;
  }

  /**
   * Waits for a durable task to settle.
   * Returns its terminal receipt, or rejects if its outcome is unknown.
   */
  private async waitForTask(taskId: TaskId<Value>, nodeId: string) {
    const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
    let unknown: Error | undefined;
    const observation = this.harness.observeCommits({
      advance(publication) {
        for (const change of publication.changes) {
          if (
            change.type === "task" &&
            change.value.id === taskId &&
            change.value.state.status === "sleeping"
          ) {
            unknown = new Error(
              `Workflow task ${nodeId} has an unknown outcome`,
            );
            unknown.name = "UnknownOutcomeError";
            cancel(unknown);
          }
        }
      },
      end() {},
    });
    try {
      const task = await this.harness.getTask(taskId, BACKGROUND_CONTEXT);
      if (task?.state.status === "sleeping") {
        const error = new Error(
          `Workflow task ${nodeId} has an unknown outcome`,
        );
        error.name = "UnknownOutcomeError";
        throw error;
      }
      return await this.harness.waitForTask(taskId, context);
    } catch (error) {
      throw unknown ?? error;
    } finally {
      observation.detach();
      cancel();
    }
  }
}
