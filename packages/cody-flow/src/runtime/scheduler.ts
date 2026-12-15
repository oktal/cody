import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import type { Value } from "#dsl/types";
import type { Argument, MatchNode } from "#graph/types";
import type { PhysicalPlan } from "./prepare.ts";
import type { PhysicalNode, PhysicalTask } from "./types.ts";

/** The case a match chose and the payload it carries, when the key had one. */
export interface Selection {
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

/** Effects requested by the scheduler as graph work becomes ready or settles. */
interface ScheduleHooks {
  /** Runs a task with its resolved inputs and returns the accepted result. */
  execute(node: PhysicalTask, inputs: Value[]): Promise<Value>;
  /** Accepts a matched case or reports why the key could not select one. */
  decide(node: MatchNode, choice: Selection | string): Promise<Selection>;
  /** Reports an unselected case before any calls in the chosen case start. */
  skipped(matchId: string, name: string): void;
  /** Cancels and drains still-running work after an execution error. */
  cancel(error: unknown, running: Iterable<Promise<unknown>>): Promise<void>;
}

/** Runs graph calls when dependencies and enclosing cases are ready. */
export async function schedule<Result extends Value>(
  plan: PhysicalPlan<Result>,
  signal: AbortSignal,
  hooks: ScheduleHooks,
): Promise<Result> {
  const ready = [...plan.roots];
  /** Nodes already queued, so a node whose last dependency and case selection arrive together starts once. */
  const queued = new Set(ready.map((node) => node.id));
  const results = new Map<string, Value>();
  const skipped = new Set<string>();
  const selected = new Map<string, Selection>();
  /** Selected matches whose own value is not yet known because it waits for their case's output. */
  const undecided = new Set<MatchNode>();
  const running = new Map<string, Promise<Completion>>();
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
        for (const subgraph of Object.values(node.cases)) skip(subgraph.nodes);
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
        hooks.execute(node, inputs).then((value) => ({
          kind: "task",
          id: node.id,
          value,
        })),
      );
    } else {
      const key = resolveValue(node.key);
      running.set(
        node.id,
        hooks.decide(node, selectCase(node, key)).then((selection) => ({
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
      hooks.skipped(match.id, name);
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
        settle(await awaitWithContext(Promise.race(running.values()), context));
    }
    if (results.size + skipped.size !== plan.nodes.length)
      throw new Error("Workflow graph has unfinished nodes");
    return resolveValue(plan.logical.graph.output) as Result;
  } catch (error) {
    await hooks.cancel(error, running.values());
    throw error;
  }
}

/** Returns the case a key names, or a message explaining why it names none. */
export function selectCase(node: MatchNode, key: Value): Selection | string {
  const declared = (name: string) => Object.hasOwn(node.cases, name);
  if (typeof key === "boolean")
    return node.display === "when"
      ? { case: String(key), payload: undefined }
      : "A match key cannot be a boolean; use when";
  if (node.display === "when") return "The condition did not produce a boolean";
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
