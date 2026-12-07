import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isJsonValue } from "@earendil-works/chord/json";
import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";
import type { TaskNode, Value } from "./index.ts";

/** The resolved inputs for one interactive agent session. */
export interface AgentInput {
  /** Instructions for the agent. */
  systemPrompt: string;
  /** Initial message for this call. */
  prompt: string;
  /** Schema of the expected output. */
  returns: TSchema;
}

/** Checks an agent result without converting it or applying schema defaults. */
export function validateAgentOutput<S extends TSchema>(schema: S, result: unknown): Static<S> & Value {
  if (!isJsonValue(result) || !Check(schema, result))
    throw new Error("Output does not match the node's return schema");
  return result;
}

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

/** The file handoff between a single node and its executor. */
export class NodeStore {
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

  async readInput(): Promise<AgentInput> {
    return JSON.parse(
      await readFile(join(this.path, "input", "request.json"), "utf8"),
    );
  }

  /** Makes the entire output visible to readers at once. */
  async writeOutput(value: Value) {
    const path = join(this.path, "output", "result.json");
    await writeFile(`${path}.tmp`, JSON.stringify(value));
    await rename(`${path}.tmp`, path);
  }

  /** Returns undefined until the writer publishes a JSON value. */
  async readOutput(): Promise<Value | undefined> {
    try {
      return JSON.parse(
        await readFile(join(this.path, "output", "result.json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}
