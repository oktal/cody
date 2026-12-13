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
import {
  graphNodes,
  type Argument,
  type ExecutionContext,
  type MatchNode,
  type NodeDefinition,
  type PhysicalNode,
  type PhysicalPlan,
  type PhysicalTask,
  type RunEvent,
  type RunEventListener,
  type RunOptions,
  type Value,
} from "./index.ts";

/** The persisted execution progress of one workflow task call. */
export interface TaskCheckpoint {
  /** The durable phase responsible for executing the call. */
  readonly phase: "run";
  /** Whether an attempt was recorded before invoking the task body. */
  readonly attempted: boolean;
}

/** The case a match chose and the payload it carries, when the key had one. */
interface Selection {
  /** The name of the chosen case. */
  readonly case: string;
  /** The value of the key's single entry for a branch key; undefined for other keys. */
  readonly payload: Value | undefined;
}

/** What one finished piece of scheduled work produced. */
type Completion =
  | { readonly kind: "task"; readonly id: string; readonly value: Value }
  | {
      readonly kind: "decision";
      readonly id: string;
      readonly selection: Selection;
    };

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
  /** Receives progress events for the current run. */
  private listener: RunEventListener | undefined;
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
      if (node.kind !== "task") continue;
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
   * `onEvent` is told of progress after each step is saved; if it throws, the error is logged and the run continues.
   */
  async run({ signal, onEvent }: RunOptions = {}): Promise<Result> {
    this.listener = onEvent;
    const onCancel = () => this.cancellation.abort(signal?.reason);
    signal?.addEventListener("abort", onCancel, { once: true });
    if (signal?.aborted) onCancel();
    try {
      const result = await this.executeGraph();
      this.cancellation.signal.throwIfAborted();
      await this.recordCompletion(result);
      this.emit({ kind: "run.completed" });
      this.cancellation.signal.throwIfAborted();
      await this.store.close();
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

  private async executeGraph(): Promise<Result> {
    const { plan } = this;
    const ready = [...plan.roots];
    /** Nodes already queued, so a node whose last dependency and case selection arrive together starts once. */
    const queued = new Set(ready.map((node) => node.id));
    const results = new Map<string, Value>();
    const skipped = new Set<string>();
    const selected = new Map<string, Selection>();
    /** Selected matches whose own value is not yet known because it waits for their case's output. */
    const undecided = new Set<MatchNode>();
    const running = new Map<string, Promise<Completion>>();
    const signal = this.cancellation.signal;
    const context = withAbortSignal(signal, BACKGROUND_CONTEXT);

    const resolveValue = (arg: Argument): Value =>
      arg.kind === "literal"
        ? arg.value
        : arg.kind === "reference"
          ? results.get(arg.nodeId)!
          : selected.get(arg.matchId)!.payload!;

    const isResolvable = (arg: Argument) =>
      arg.kind !== "reference" || results.has(arg.nodeId);

    /** Whether the node is at the top level or in a case that was selected. */
    const isActive = (node: PhysicalNode) => {
      const scope = plan.scopes.get(node.id);
      return !scope || selected.get(scope.matchId)?.case === scope.case;
    };

    const enqueue = (node: PhysicalNode) => {
      if (
        queued.has(node.id) ||
        !isActive(node) ||
        !node.dependencies.every((dep) => results.has(dep))
      )
        return;
      queued.add(node.id);
      ready.push(node);
    };

    const skip = (nodes: readonly { id: string }[]) => {
      for (const { id } of nodes) {
        skipped.add(id);
        const node = plan.byId.get(id)!;
        if (node.kind === "match")
          for (const subgraph of Object.values(node.cases))
            skip(subgraph.nodes);
      }
    };

    const complete = (id: string, value: Value) => {
      results.set(id, value);
      for (const next of plan.dependents.get(id)!) enqueue(next);
      // A match that waited for this value can now finish too.
      for (const match of undecided) {
        const { output } = match.cases[selected.get(match.id)!.case]!;
        if (!isResolvable(output)) continue;
        undecided.delete(match);
        complete(match.id, resolveValue(output));
      }
    };

    const start = (node: PhysicalNode) => {
      if (node.kind === "task") {
        const inputs = node.arguments.map(resolveValue);
        running.set(
          node.id,
          this.executeNode(node, inputs).then((value) => ({
            kind: "task",
            id: node.id,
            value,
          })),
        );
      } else {
        const key = resolveValue(node.key);
        running.set(
          node.id,
          this.decide(node, key).then((selection) => ({
            kind: "decision",
            id: node.id,
            selection,
          })),
        );
      }
    };

    const settle = (completion: Completion) => {
      running.delete(completion.id);
      if (completion.kind === "task") {
        complete(completion.id, completion.value);
        return;
      }
      const match = plan.byId.get(completion.id) as MatchNode;
      selected.set(match.id, completion.selection);
      for (const [name, subgraph] of Object.entries(match.cases)) {
        if (name === completion.selection.case) continue;
        skip(subgraph.nodes);
        this.emit({ kind: "branch.skipped", nodeId: match.id, case: name });
      }
      const chosen = match.cases[completion.selection.case]!;
      for (const node of chosen.nodes) enqueue(plan.byId.get(node.id)!);
      undecided.add(match);
      // Completing nothing here would strand a match whose output is already known.
      if (isResolvable(chosen.output)) {
        undecided.delete(match);
        complete(match.id, resolveValue(chosen.output));
      }
    };

    try {
      while (ready.length || running.size) {
        signal.throwIfAborted();
        const node = ready.shift();
        if (node) start(node);
        else
          settle(
            await awaitWithContext(Promise.race(running.values()), context),
          );
      }
      if (results.size + skipped.size !== graphNodes(plan.logical.graph).length)
        throw new Error("Workflow graph has unfinished nodes");
      return resolveValue(plan.logical.graph.output) as Result;
    } catch (error) {
      this.cancellation.abort(error);
      await this.cancelActiveNodes(running.values());
      throw error;
    }
  }

  /**
   * Reads a match's key, saves the case it names, and returns that case.
   * When the key names no declared case, saves the rejection and the run's failure, then rejects.
   */
  private async decide(node: MatchNode, key: Value): Promise<Selection> {
    const chosen = this.normalize(node, key);
    if (typeof chosen === "string") return this.failRun(node.id, chosen, true);
    await this.conversation.commit(
      (tx) =>
        tx.appendEntry(this.conversation.id, {
          kind: "flow.branch.selected",
          data: { runId: this.runId, nodeId: node.id, case: chosen.case },
        }),
      BACKGROUND_CONTEXT,
    );
    this.emit({ kind: "branch.selected", nodeId: node.id, case: chosen.case });
    return chosen;
  }

  /** Returns the case a key names, or a message explaining why it names none. */
  private normalize(node: MatchNode, key: Value): Selection | string {
    const declared = (name: string) => Object.hasOwn(node.cases, name);
    if (typeof key === "boolean")
      return node.display === "when"
        ? { case: String(key), payload: undefined }
        : "A match key cannot be a boolean; use when";
    if (node.display === "when")
      return "The condition did not produce a boolean";
    if (typeof key === "string")
      return declared(key)
        ? { case: key, payload: undefined }
        : `The key '${key}' does not name a declared case`;
    if (typeof key !== "object" || key === null || Array.isArray(key))
      return "The key must be a case name or an object with one case";
    const entries = Object.entries(key);
    if (entries.length !== 1)
      return `The key must have exactly one case, but has ${entries.length}`;
    const [name, payload] = entries[0]!;
    return declared(name)
      ? { case: name, payload }
      : `The key '${name}' does not name a declared case`;
  }

  /** Records that the run failed at a node (and, for a `rejection`, that its match rejected the key), delivers the failure, and throws it. */
  private async failRun(
    nodeId: string,
    message: string,
    rejection = false,
  ): Promise<never> {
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
    this.emit({ kind: "run.failed", nodeId, message });
    throw new Error(message);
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

  /**
   * Creates and executes a durable task with the node's resolved inputs.
   * Returns its accepted result, or records its failure and rejects.
   */
  private async executeNode(
    node: PhysicalTask,
    inputs: Value[],
  ): Promise<Value> {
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
    this.emit({ kind: "task.started", nodeId: node.id });
    const settled = await this.waitForTask(taskId, node.id);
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
