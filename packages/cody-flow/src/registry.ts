import type { Value, Workflow, WorkflowModule } from "./index.ts";

/** Tracks workflow objects created by the workflow factory. */
class WorkflowRegistry {
  /** Workflow objects recognized by this registry. */
  private readonly workflows = new WeakSet<Workflow<never, Value>>();

  /** Source modules associated with loaded workflows. */
  private readonly modules = new WeakMap<
    Workflow<never, Value>,
    WorkflowModule
  >();

  /** Associates a loaded workflow with its source module. */
  setModule(workflow: Workflow<never, Value>, module: WorkflowModule): void {
    this.modules.set(workflow, Object.freeze({ ...module }));
  }

  /** Returns the source module associated with a loaded workflow. */
  getModule(workflow: Workflow<never, Value>): WorkflowModule | undefined {
    return this.modules.get(workflow);
  }

  /** Records a workflow created by the workflow factory. */
  register(workflow: Workflow<never, Value>): void {
    this.workflows.add(workflow);
  }

  /** Returns whether a value was created by the workflow factory. */
  has(value: unknown): value is Workflow<never, Value> {
    return (
      typeof value === "object" &&
      value !== null &&
      this.workflows.has(value as Workflow<never, Value>)
    );
  }
}

export const registry = new WorkflowRegistry();
