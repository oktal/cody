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
import type {
  Argument,
  ExecutionContext,
  NodeDefinition,
  PhysicalPlan,
  PhysicalNode,
  Value,
} from "./index.ts";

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
  private readonly runId: string;
  private readonly store: ExecutionStore;
  private readonly cancellation = new AbortController();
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
  ) {
    this.runId = runId;
    this.store = store;
    this.plan = plan;
    this.harness = harness;
    this.registry = registry;
    this.tasks = new Map();
    for (const node of plan.nodes) {
      const resources = {
        runId,
        workflowName: plan.logical.name,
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
  ): Promise<Execution<Result>> {
    const runId = randomUUID();
    const store = await ExecutionStore.create(runId);
    const execution = new Execution(
      plan,
      harness,
      registry,
      cwd,
      mux,
      runId,
      store,
    );
    execution.registerTasks();
    try {
      execution.conversation = await execution.createConversation();
      return execution;
    } catch (error) {
      execution[Symbol.dispose]();
      await store.close();
      throw error;
    }
  }

  /**
   * Executes ready nodes and records the completed workflow output.
   * Returns that output, or rejects when execution cannot complete.
   */
  async run(signal?: AbortSignal): Promise<Result> {
    const onCancel = () => this.cancellation.abort(signal?.reason);
    signal?.addEventListener("abort", onCancel, { once: true });
    if (signal?.aborted) onCancel();
    try {
      const result = await this.executeGraph();
      this.cancellation.signal.throwIfAborted();
      await this.recordCompletion(result);
      this.cancellation.signal.throwIfAborted();
      await this.store.close();
      return result;
    } finally {
      signal?.removeEventListener("abort", onCancel);
    }
  }

  private async executeGraph(): Promise<Result> {
    const ready = [...this.plan.roots];
    const results = new Map<string, Value>();
    const running = new Map<string, Promise<{ id: string; value: Value }>>();
    const signal = this.cancellation.signal;
    const context = withAbortSignal(signal, BACKGROUND_CONTEXT);

    const resolveValue = (arg: Argument) =>
      arg.kind === "literal" ? arg.value : results.get(arg.nodeId)!;

    const start = (node: PhysicalNode) => {
      const inputs = node.arguments.map(resolveValue);
      const completion = this.executeNode(node, inputs).then(value => ({ id: node.id, value }));
      running.set(node.id, completion);
    };

    const nodeCompleted = ({ id, value }: { id: string; value: Value }) => {
      running.delete(id);
      results.set(id, value);
      for (const next of this.plan.dependents.get(id)!) {
        if (next.dependencies.every(dep => results.has(dep))) ready.push(next);
      }
    };

    try {
      while (ready.length || running.size) {
        signal.throwIfAborted();
        const node = ready.shift();
        if (node) start(node);
        else nodeCompleted(await awaitWithContext(Promise.race(running.values()), context));
      }
      if (results.size !== this.plan.nodes.length) throw new Error("Workflow graph has unfinished nodes");
      return resolveValue(this.plan.logical.graph.output) as Result;
    } catch (error) {
      this.cancellation.abort(error);
      await this.cancelActiveNodes(running.values());
      throw error;
    }
  }

  private async invoke(
    definition: NodeDefinition<Value[], Value>,
    inputs: Value[],
    resources: Omit<ExecutionContext, "signal">,
    taskSignal?: AbortSignal,
  ) {
    const signal = taskSignal
      ? AbortSignal.any([this.cancellation.signal, taskSignal])
      : this.cancellation.signal;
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

  private async cancelActiveNodes(running: Iterable<Promise<unknown>>) {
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
      console.warn(`Could not confirm cancellation of workflow ${this.runId}:`, error);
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

  /**
   * Creates and executes a durable task with the node's resolved inputs.
   * Returns its accepted result, or records its failure and rejects.
   */
  private async executeNode(node: PhysicalNode, inputs: Value[]): Promise<Value> {
    const taskId = await this.conversation.commit(async (tx) => {
      this.cancellation.signal.throwIfAborted();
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

  /** Records the result of a completed workflow. */
  private async recordCompletion(output: Result): Promise<void> {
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

/**
 * Defines the durable work for one graph node.
 * Returns a task definition that accepts the node's resolved arguments.
 */
function defineDurableTask(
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
