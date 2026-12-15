import {
  BACKGROUND_CONTEXT,
  awaitWithContext,
  withAbortSignal,
  withCancel,
} from "@earendil-works/chord/context";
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
import { copyJson, isJsonValue } from "@earendil-works/chord/json";
import { randomUUID } from "node:crypto";
import { ExecutionStore } from "./store.ts";
import { WorkflowDisplay } from "./display.ts";
import type { Value } from "#dsl/types";
import type { ExecutionContext, NodeDefinition } from "#nodes/types";
import type { PhysicalPlan } from "./prepare.ts";

/** The persisted execution progress of one workflow task call. */
export interface TaskCheckpoint {
  /** The durable phase responsible for executing the call. */
  readonly phase: "run";
  /** Whether an attempt was recorded before invoking the task body. */
  readonly attempted: boolean;
}

/** Persists one run and submits its tasks to the shared durable harness. */
export class DurableRun<Result extends Value> implements Disposable {
  /** The physical plan selected for this run. */
  private readonly plan: PhysicalPlan<Result>;
  /** The shared Harness that executes durable task instances. */
  private readonly harness: Harness;
  /** The shared registry containing active runs' task definitions. */
  private readonly registry: Registry;
  /** The unique identity of this run. */
  readonly runId: string;
  /** The shared desktop presentation for all sessions in this run. */
  readonly display: WorkflowDisplay;
  /** Project directory for programs started by the workflow. */
  readonly cwd: string;
  private readonly store: ExecutionStore;
  /** Cancels work submitted on behalf of this run. */
  private readonly signal: AbortSignal;
  private readonly activeBodies = new Set<Promise<Value>>();
  /** Durable definitions indexed by their graph node IDs. */
  private readonly tasks: Map<
    string,
    DurableTask<Value[], TaskCheckpoint, Value, object>
  >;
  /** The task registrations owned by this run. */
  private readonly extension: Extension;
  /** The conversation initialized by the factory for this run. */
  private conversation!: Conversation;

  private constructor(
    plan: PhysicalPlan<Result>,
    harness: Harness,
    registry: Registry,
    cwd: string,
    mux: ExecutionContext["mux"],
    runId: string,
    store: ExecutionStore,
    signal: AbortSignal,
  ) {
    this.runId = runId;
    this.cwd = cwd;
    this.display = new WorkflowDisplay(mux, runId, plan.logical.name);
    this.signal = signal;
    this.store = store;
    this.plan = plan;
    this.harness = harness;
    this.registry = registry;
    this.tasks = new Map();
    for (const node of plan.nodes) {
      if (node.kind !== "task") continue;
      const resources = {
        display: this.display,
        cwd,
        mux,
        store: store.forNode(node),
      };
      const task = defineDurableTask(`${runId}:${node.id}`, (inputs, signal) =>
        this.invoke(node.definition, inputs, resources, signal),
      );
      this.tasks.set(node.id, task);
    }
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
    cwd: string,
    mux: ExecutionContext["mux"],
    signal: AbortSignal,
  ): Promise<DurableRun<Result>> {
    const runId = randomUUID();
    const store = await ExecutionStore.create(runId);
    const run = new DurableRun(
      plan,
      harness,
      registry,
      cwd,
      mux,
      runId,
      store,
      signal,
    );
    run.registerTasks();
    try {
      run.conversation = await run.createConversation();
      return run;
    } catch (error) {
      run[Symbol.dispose]();
      await store.close();
      throw error;
    }
  }

  /** Removes the transient node files after a successful run. */
  closeFiles(): Promise<void> {
    return this.store.close();
  }

  /** Records the match's selected case before its calls become eligible. */
  async recordSelection(nodeId: string, name: string): Promise<void> {
    await this.conversation.commit(
      (tx) =>
        tx.appendEntry(this.conversation.id, {
          kind: "flow.branch.selected",
          data: { runId: this.runId, nodeId, case: name },
        }),
      BACKGROUND_CONTEXT,
    );
  }

  /** Records a failed run and, if its key was invalid, the match rejection. */
  async recordFailure(
    nodeId: string,
    message: string,
    rejection = false,
  ): Promise<void> {
    await this.conversation.commit(async (tx) => {
      if (rejection)
        await tx.appendEntry(this.conversation.id, {
          kind: "flow.branch.rejected",
          data: { runId: this.runId, nodeId, reason: message },
        });
      await tx.appendEntry(this.conversation.id, {
        kind: "flow.run.failed",
        data: { runId: this.runId, nodeId, message },
      });
    }, BACKGROUND_CONTEXT);
  }

  private async invoke(
    definition: NodeDefinition<Value[], Value>,
    inputs: Value[],
    resources: Omit<ExecutionContext, "signal">,
    taskSignal?: AbortSignal,
  ) {
    const signal = taskSignal
      ? AbortSignal.any([this.signal, taskSignal])
      : this.signal;
    signal.throwIfAborted();
    const body = Promise.resolve(
      definition.execute({ ...resources, signal }, ...inputs),
    );
    this.activeBodies.add(body);
    try {
      return await awaitWithContext(
        body,
        withAbortSignal(signal, BACKGROUND_CONTEXT),
      );
    } finally {
      void body.finally(() => this.activeBodies.delete(body)).catch(() => {});
    }
  }

  /** Aborts the durable conversation and waits briefly for started work to settle. */
  async cancelActiveNodes(running: Iterable<Promise<unknown>>) {
    const cleanup = withAbortSignal(
      AbortSignal.timeout(3000),
      BACKGROUND_CONTEXT,
    );
    const drain = Promise.allSettled([...running, ...this.activeBodies]);
    try {
      await awaitWithContext(
        Promise.all([this.conversation.abort(cleanup), drain]),
        cleanup,
      );
    } catch (error) {
      console.warn(
        `Could not confirm cancellation of workflow ${this.runId}:`,
        error,
      );
    }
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
    const plan = this.plan.logical;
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
              graph: plan.graph,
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

  /** Submits one task and records its creation in the same commit. */
  submit(nodeId: string, inputs: Value[]): Promise<TaskId<Value>> {
    return this.conversation.commit(async (tx) => {
      this.signal.throwIfAborted();
      const taskId = await tx.createTask(this.tasks.get(nodeId)!, inputs, {
        ownership: { kind: "conversation" },
      });
      await tx.appendEntry(this.conversation.id, {
        kind: "flow.task.created",
        data: { runId: this.runId, nodeId, taskId },
      });
      return taskId;
    }, BACKGROUND_CONTEXT);
  }

  /** Records the result of a completed workflow. */
  async recordCompletion(output: Result): Promise<void> {
    await this.conversation.commit(
      (tx) =>
        tx.appendEntry(this.conversation.id, {
          kind: "flow.run.completed",
          data: copyJson({ runId: this.runId, output }),
        }),
      BACKGROUND_CONTEXT,
    );
  }

  /**
   * Waits for a durable task to settle.
   * Returns its terminal receipt, or rejects if its outcome is unknown.
   */
  async waitForTask(taskId: TaskId<Value>, nodeId: string) {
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

/**
 * Defines the durable work for one graph node.
 * Returns a task definition that accepts the node's resolved arguments.
 */
export function defineDurableTask(
  id: string,
  execute: (inputs: Value[], signal?: AbortSignal) => Promise<Value>,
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
              signals: [
                { signal: "flow.task.interrupted", key: String(call.id) },
              ],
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
          result = await execute(call.input, context.abortSignal);
          if (!isJsonValue(result))
            throw new TypeError("Expected a concrete JSON value");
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
