import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import type { CommandResult, CommandSpec, SessionId } from "cody-core";
import type { Static, TSchema } from "typebox";
import { resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { AgentOptions, AsValue, ExecOptions, Value } from "#dsl/types";
import { resolveModelOption, type Model } from "#dsl/model";
import { inheritedExtensionArgs } from "./extension-args.ts";
import { stopNodeSession } from "./session.ts";
import { validateAgentOutput } from "./output.ts";
import type { ExecutionContext, NodeDefinition } from "./types.ts";

/**
 * Executes a program in the background and waits for termination
 */
export class Exec<Args extends Value[]>
  implements NodeDefinition<Args, CommandResult>
{
  /**
   * Command display name
   */
  readonly name: string;

  /**
   * Builds the command invocation from runtime inputs.
   */
  private readonly command: (...inputs: Args) => ExecOptions;

  constructor(name: string, command: (...inputs: Args) => ExecOptions) {
    this.name = name;
    this.command = command;
  }

  async execute(
    context: ExecutionContext,
    ...inputs: Args
  ): Promise<CommandResult> {
    const { mux, signal } = context;
    const options = this.command(...inputs);
    const { maxOutputBytes = 1048576, rejectOnNonZeroExit = true } = options;
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
      throw new Error("maxOutputBytes must be a positive safe integer");
    }

    signal.throwIfAborted();

    const command = this.resolveCommand(options, context.cwd);
    const session = await mux.start(command);

    let result: CommandResult;

    try {
      signal.throwIfAborted();
      context.display.show(session, this.name);
      result = await mux.wait(session, { maxOutputBytes, signal });
    } catch (error) {
      await stopNodeSession(mux, session, {
        warning: `Could not stop command session ${session}. It may still be running.`,
      });
      throw error;
    }

    if (rejectOnNonZeroExit && result.exitCode !== 0) {
      throw new Error(
        `Command '${this.name}' exited with code ${result.exitCode}`,
      );
    }

    return result;
  }

  /** Builds a command with its working directory resolved against the execution directory. */
  private resolveCommand(
    options: ExecOptions,
    executionDirectory: string,
  ): CommandSpec {
    const command: CommandSpec = {
      executable: options.executable,
      cwd: resolve(executionDirectory, options.cwd ?? "."),
    };

    if (options.args !== undefined) {
      command.args = options.args;
    }

    if (options.inheritEnv !== undefined) {
      command.inheritEnv = options.inheritEnv;
    }

    if (options.env !== undefined) {
      command.env = options.env;
    }

    return command;
  }
}

/** A node definition backed by a TypeScript function. */
export class Fn<Args extends Value[], Result extends Value>
  implements NodeDefinition<Args, Result>
{
  readonly name: string;
  private readonly body: (...inputs: Args) => Result | Promise<Result>;

  constructor(
    name: string,
    body: (...inputs: Args) => Result | Promise<Result>,
  ) {
    this.name = name;
    this.body = body;
  }

  execute(context: ExecutionContext, ...inputs: Args) {
    return awaitWithContext(
      Promise.resolve(this.body(...inputs)),
      withAbortSignal(context.signal, BACKGROUND_CONTEXT),
    );
  }
}

/** A node definition backed by a prompted agent. */
export class Agent<Args extends Value[], S extends TSchema>
  implements NodeDefinition<Args, AsValue<Static<S>>>
{
  readonly name: string;
  readonly options: AgentOptions<Args, S>;
  /** The model and reasoning level resolved from `options.model` once, when this task was declared. */
  private readonly model: Model | undefined;

  constructor(name: string, options: AgentOptions<Args, S>) {
    this.name = name;
    this.options = Object.freeze({ ...options });
    this.model = resolveModelOption(options.model);
  }

  async execute(
    context: ExecutionContext,
    ...inputs: Args
  ): Promise<AsValue<Static<S>>> {
    const { store, signal, mux } = context;
    signal.throwIfAborted();
    const { cwd: directory } = this.options;
    const requested =
      typeof directory === "function" ? directory(...inputs) : directory;
    const cwd =
      requested === undefined ? context.cwd : resolve(context.cwd, requested);
    await store.writeInput({
      ...(this.model === undefined ? {} : { model: this.model }),
      systemPrompt: this.options.systemPrompt,
      prompt: this.options.prompt(...inputs),
      returns: this.options.returns,
    });
    signal.throwIfAborted();
    const session = await mux.start({
      executable: process.execPath,
      args: [
        fileURLToPath(new URL("../../../../bin/cody", import.meta.url)),
        ...inheritedExtensionArgs(process.argv.slice(2)),
      ],
      cwd,
      env: { CODY_FLOW_NODE_DIR: store.path },
    });
    try {
      signal.throwIfAborted();
      context.display.show(session, this.name);
      return await this.waitForOutput(session, context);
    } catch (error) {
      await stopNodeSession(mux, session, {
        checkRunning: true,
        warning: `Could not stop ${session}:`,
      });
      throw error;
    }
  }

  private async waitForOutput(
    session: SessionId,
    { store, mux, signal }: ExecutionContext,
  ) {
    for (;;) {
      signal.throwIfAborted();
      const output = await store.readOutput();
      if (output !== undefined)
        return validateAgentOutput(this.options.returns, output);
      if (!(await mux.isRunning(session))) {
        const last = await store.readOutput();
        if (last !== undefined)
          return validateAgentOutput(this.options.returns, last);
        throw new Error(
          `Agent '${this.name}' exited without submitting a result`,
        );
      }
      await pause(500, undefined, { signal });
    }
  }
}
