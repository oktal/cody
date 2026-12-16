import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelId, type ReasoningEffort } from "#dsl/model";
import type { Value } from "#dsl/types";
import type { TaskNode } from "#graph/types";
import type { AgentInput, NodeFiles } from "#nodes/types";

/** Temporary input and output storage owned by one workflow execution. */
export class ExecutionStore {
  private readonly path: string;

  private constructor(runId: string) {
    this.path = join(tmpdir(), `cody-flow-${runId}`);
  }

  static async create(runId: string) {
    const store = new ExecutionStore(runId);
    await mkdir(store.path, { mode: 0o700 });
    return store;
  }

  forNode(node: TaskNode): NodeStore {
    const name = node.name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
    return new NodeStore(
      join(this.path, `${name}-${node.id.slice("node-".length)}`),
    );
  }

  async close() {
    await rm(this.path, { recursive: true, force: true });
  }
}

/** Error details preserved when a node reports a failure. */
type FailureDetails = Pick<Error, "name" | "message" | "stack">;

/** A node failure that can be saved as JSON. */
class NodeFailure {
  /** The original error name, such as `TypeError`. */
  readonly name: string;
  /** The original error message. */
  readonly message: string;
  /** The stack trace from the child process, when available. */
  readonly stack?: string;

  constructor({ name, message, stack }: FailureDetails) {
    this.name = name;
    this.message = message;
    if (stack !== undefined) this.stack = stack;
  }

  /** Captures the error as it appeared in the failing node. */
  static fromError(error: Error): NodeFailure {
    return new NodeFailure(error);
  }

  /** Recreates a plain Error with the original name, message, and stack trace. */
  toError(): Error {
    return Object.assign(new Error(this.message), {
      name: this.name,
      stack: this.stack,
    });
  }
}

/** The value a node returned or the reason it failed. */
type NodeOutput<E = Error> = { value: Value } | { error: E };

/** The file handoff between a single node and its executor. */
export class NodeStore implements NodeFiles {
  /** Directory identifying this node to a child process. */
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async writeInput(input: AgentInput) {
    await mkdir(this.path, { mode: 0o700 });
    await mkdir(join(this.path, "input"));
    await mkdir(join(this.path, "output"));
    await writeFile(
      join(this.path, "input", "request.json"),
      JSON.stringify(input),
    );
  }

  /** Reads the input written by `writeInput`, parsing the model ID back into a `ModelId`. */
  async readInput(): Promise<AgentInput> {
    const {
      model,
      ...input
    }: Omit<AgentInput, "model"> & {
      model?: { id: string; reasoning?: ReasoningEffort };
    } = JSON.parse(
      await readFile(join(this.path, "input", "request.json"), "utf8"),
    );
    if (model === undefined) return input;
    return { ...input, model: { ...model, id: ModelId.parse(model.id) } };
  }

  /** Makes the entire output visible to readers at once. */
  async writeOutput(output: NodeOutput) {
    const path = join(this.path, "output", "result.json");
    const record: NodeOutput<NodeFailure> =
      "error" in output
        ? { error: NodeFailure.fromError(output.error) }
        : output;
    await writeFile(`${path}.tmp`, JSON.stringify(record));
    await rename(`${path}.tmp`, path);
  }

  /** Returns the node's value or throws its error. Returns undefined until the node publishes either. */
  async readOutput(): Promise<Value | undefined> {
    try {
      const output: NodeOutput<FailureDetails> = JSON.parse(
        await readFile(join(this.path, "output", "result.json"), "utf8"),
      );
      if ("error" in output) throw new NodeFailure(output.error).toError();
      return output.value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}
