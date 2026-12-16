import type { HerdrMux, Mux } from "cody-core";
import type { TSchema } from "typebox";
import type { Model } from "#dsl/model";
import type { Value } from "#dsl/types";
import type { WorkflowDisplay } from "#runtime/display";

/** Resources available during one node execution. */
export interface ExecutionContext {
  /** Presentation shared by the run's command and agent sessions. */
  readonly display: WorkflowDisplay;
  /** Working directory for node commands. */
  readonly cwd: string;
  /** Temporary input and output for this call. */
  readonly store: NodeFiles;
  /** Terminal host for interactive programs. */
  readonly mux: Mux & Pick<HerdrMux, "isRunning">;
  /** Cancellation signal for this execution, when provided. */
  readonly signal: AbortSignal;
}

/** Reusable work that executes with concrete inputs. */
export interface NodeDefinition<Args extends Value[], Result extends Value> {
  /** Display name shared by calls to this definition. */
  readonly name: string;
  /** Executes one call with resolved inputs. */
  execute(context: ExecutionContext, ...inputs: Args): Result | Promise<Result>;
}

/** The resolved inputs for one interactive agent session. */
export interface AgentInput {
  /** Initial model for this session and its reasoning effort. When unspecified, the backend chooses. */
  model?: Model;
  /** Instructions for the agent. */
  systemPrompt: string;
  /** Initial message for this call. */
  prompt: string;
  /** Schema of the expected output. */
  returns: TSchema;
}

/** The input and result handoff used by a node and its child process. */
export interface NodeFiles {
  /** Directory identifying the handoff to the child process. */
  readonly path: string;
  /** Publishes the resolved input before the child starts. */
  writeInput(input: AgentInput): Promise<void>;
  /** Returns the submitted result, or undefined if none is available. */
  readOutput(): Promise<Value | undefined>;
}
