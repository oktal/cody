import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
  type Context,
} from "@earendil-works/chord/context";
import {
  AppStatus,
  execute,
  localId,
  TerminalInspect,
  TerminalRead,
  TerminalKill,
  TerminalList,
  TerminalRun,
  type CommandRunner,
  type TerminalState,
} from "./commands.ts";
import type {
  CommandSpec,
  CommandResult,
  Mux,
  SessionId,
  WaitOptions,
} from "../index.ts";
import type { HerdrMuxOptions } from "./types.ts";
import { HerdrGroup, MuxPresentationUnavailableError } from "./group.ts";
import { HerdrLaunchError, launchWasRejected } from "./launch.ts";

export { HerdrLaunchError, MuxPresentationUnavailableError };

const INITIAL_HISTORY_LINES = 128;
const MAX_HISTORY_LINES = 0xffffffff;
const TERMINATION_POLL_INTERVAL_MS = 100;

/** Recovered terminal output and whether any content was omitted. */
interface Output {
  /** Text recovered from the terminal. */
  text: string;
  /** Whether output was omitted or recovery was incomplete. */
  truncated: boolean;
}

function checkText(value: string, name: string): void {
  if (typeof value !== "string" || value.includes("\0"))
    throw new Error(`${name} must be a string without NUL characters`);
}

/** Validates an invocation and snapshots its arguments and environment overrides. */
function prepareLaunch(command: CommandSpec): CommandSpec {
  const { executable, cwd } = command;

  checkText(executable, "Executable");
  if (!executable) {
    throw new Error("Executable is required");
  }

  checkText(cwd, "Working directory");
  if (!isAbsolute(cwd)) {
    throw new Error("Working directory must be absolute");
  }

  const args = [...(command.args ?? [])];
  for (const argument of args) {
    checkText(argument, "Argument");
  }

  const env: Record<string, string> = {};
  if (command.inheritEnv) {
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
  }
  Object.assign(env, command.env);

  for (const [key, value] of Object.entries(env)) {
    if (!key || key.includes("=") || key.includes("\0")) {
      throw new Error(`Invalid environment key: ${key}`);
    }
    checkText(value, `Environment value for ${key}`);
  }

  return { executable, cwd, args, env };
}

/** Hosts independent programs in hc, with optional disposable desktop attachments. */
export class HerdrMux implements Mux {
  /** Desktop presentation capability, absent in headless mode. */
  declare readonly show?: NonNullable<Mux["show"]>;
  /** Native JSON command executor. */
  private readonly run: CommandRunner;
  /**
   * The desktop space each group was first shown in, by group key.
   * A group's sessions stay together there even after the user switches to another space.
   */
  private readonly groupSpaces = new Map<string, string>();

  constructor(options: HerdrMuxOptions) {
    this.run = options.command ?? execute;
    if (!options.headless)
      this.show = async (session, { group, title } = {}) => {
        if (typeof session !== "string" || !localId(session))
          throw new MuxPresentationUnavailableError(
            "A local Herdr session ID is required",
          );
        const space =
          (group && this.groupSpaces.get(group.key)) ??
          (await new AppStatus().execute(this.run));
        const destination = new HerdrGroup(
          this.run,
          space,
          group,
          session,
          options.hcExecutable,
        );
        await destination.show(session, title);
        if (group) this.groupSpaces.set(group.key, space);
      };
  }

  async start(command: CommandSpec): Promise<SessionId> {
    let prepared: CommandSpec;
    try {
      prepared = prepareLaunch(command);
    } catch (error) {
      throw new HerdrLaunchError("not-started", error);
    }
    try {
      return (await new TerminalRun({ command: prepared }).execute(
        this.run,
      )) as SessionId;
    } catch (error) {
      throw new HerdrLaunchError(
        launchWasRejected(error) ? "not-started" : "unknown",
        error,
      );
    }
  }

  /** Whether the underlying program is live, independently of any attached pane. */
  async isRunning(session: SessionId): Promise<boolean> {
    const terminals = await new TerminalList().execute(this.run);
    return terminals.some((t) => t.address === session && t.state === "live");
  }

  async wait(
    session: SessionId,
    options: WaitOptions = {},
  ): Promise<CommandResult> {
    const { signal, maxOutputBytes = 1048576 } = options;

    signal?.throwIfAborted();

    if (!localId(session)) {
      throw new Error("A local Herdr session ID is required");
    }

    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
      throw new Error("maxOutputBytes must be a positive safe integer");
    }

    const context = signal
      ? withAbortSignal(signal, BACKGROUND_CONTEXT)
      : BACKGROUND_CONTEXT;

    const terminal = await this.waitForTermination(session, context);
    const output = await this.readOutput(session, maxOutputBytes, context);

    return {
      output: output.text,
      exitCode: terminal.exit_code,
      truncated: terminal.screen !== "exact" || output.truncated,
    };
  }

  /** Waits for program termination and validates the reported exit code. */
  private async waitForTermination(
    session: SessionId,
    context: Context,
  ): Promise<TerminalState & { exit_code: number }> {
    while (true) {
      context.abortSignal?.throwIfAborted();

      const terminal = await awaitWithContext(
        new TerminalInspect({ id: session }).execute(this.run),
        context,
      );

      if (terminal.state === "finished") {
        const exitCode = terminal.exit_code;

        if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) {
          const reason = terminal.reason ?? "unknown";

          throw new Error(
            `Session ${session} terminated without an exit code (${reason})`,
          );
        }

        return { ...terminal, exit_code: exitCode };
      }

      await sleep(TERMINATION_POLL_INTERVAL_MS, undefined, {
        signal: context.abortSignal,
      });
    }
  }

  /** Reads terminal output, retaining its end when it exceeds the byte limit. */
  private async readOutput(
    session: SessionId,
    maxOutputBytes: number,
    context: Context,
  ): Promise<Output> {
    let requestedLines = INITIAL_HISTORY_LINES;
    let previousText: string | undefined;
    let recoveryIncomplete = false;

    while (true) {
      context.abortSignal?.throwIfAborted();

      const history = await awaitWithContext(
        new TerminalRead({
          id: session,
          lines: requestedLines,
        }).execute(this.run),
        context,
      );

      if (!history.complete) {
        recoveryIncomplete = true;
      }

      const output = this.truncateOutput(history.text, maxOutputBytes);

      if (output.truncated) {
        return output;
      }

      if (requestedLines === MAX_HISTORY_LINES) {
        return {
          text: output.text,
          truncated: true,
        };
      }

      if (history.text === previousText) {
        return {
          text: output.text,
          truncated: recoveryIncomplete,
        };
      }

      previousText = history.text;
      requestedLines = Math.min(requestedLines * 2, MAX_HISTORY_LINES);
    }
  }

  /** Retains the end of output when it exceeds the byte limit. */
  private truncateOutput(text: string, maxBytes: number): Output {
    const bytes = Buffer.from(text, "utf8");

    if (bytes.length <= maxBytes) {
      return { text, truncated: false };
    }

    return {
      text: bytes.subarray(-maxBytes).toString("utf8"),
      truncated: true,
    };
  }

  async stop(session: SessionId): Promise<void> {
    if (typeof session !== "string" || !localId(session))
      throw new Error("A local Herdr session ID is required");
    await new TerminalKill({ id: session }).execute(this.run);
  }
}
