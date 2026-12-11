import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
  type Context,
} from "@earendil-works/chord/context";
import {
  AppList,
  AppStatus,
  execute,
  HcAttach,
  localId,
  TabRename,
  TerminalFind,
  TerminalGet,
  TerminalInspect,
  TerminalRead,
  TerminalKill,
  TerminalList,
  TerminalRun,
  type CommandRunner,
  type Terminal,
  type TerminalState,
} from "./commands.ts";
import type { CommandSpec, CommandResult, Mux, SessionId, WaitOptions } from "../index.ts";
import type { HerdrMuxOptions } from "./types.ts";
import { HerdrLaunchError, launchWasRejected } from "./launch.ts";

export { HerdrLaunchError } from "./launch.ts";

/** A presentation request that cannot be fulfilled in the current desktop space. */
export class MuxPresentationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MuxPresentationUnavailableError";
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new MuxPresentationUnavailableError(message);
}

function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 28)}`;
}

/** Maximum terminal name length accepted by hc. */
const HC_NAME_MAX_LENGTH = 32;
const NAME_SEPARATOR = "-";
const FALLBACK_TASK_NAME = "task";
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

/** Builds a readable attachment name while preserving the full terminal ID. */
function attachmentName(title: string | undefined, terminalId: SessionId, viewKey: string): string {
  if (!title) return viewKey;

  const suffix = `${NAME_SEPARATOR}${terminalId}`;
  const maxPrefixLength = HC_NAME_MAX_LENGTH - suffix.length;
  if (maxPrefixLength <= 0) return viewKey;

  const titleParts = title.toLowerCase().match(/[a-z0-9]+/g);
  const slug = titleParts?.join(NAME_SEPARATOR) ?? FALLBACK_TASK_NAME;
  const prefix = slug.slice(0, maxPrefixLength).replace(/-$/, "");
  return `${prefix}${suffix}`;
}

/** A disposable attachment of one session to a particular space and tab. */
class HerdrAttachment {
  /** Stable lookup key for this session's view in this tab. */
  private readonly viewKey: string;
  /** Native attachment name displayed in the agent tree. */
  readonly name: string;
  /** Literal invocation of the attachment client, not the underlying program. */
  private readonly terminal: HcAttach;
  /** Desktop space receiving the attachment. */
  private readonly space: string;
  /** Desktop tab receiving the attachment. */
  private readonly tab: string;

  /** Parent session of the visible attachment. */
  private readonly parent: SessionId | undefined;

  constructor(terminal: HcAttach, space: string, tab: string, parent?: SessionId, title?: string) {
    this.parent = parent;
    this.terminal = terminal;
    this.space = space;
    this.tab = tab;
    this.viewKey = stableId("mx", terminal.terminal, space, tab);
    this.name = attachmentName(title, terminal.terminal, this.viewKey);
  }

  async ensureVisible(run: CommandRunner): Promise<void> {
    await new TerminalGet({ id: this.terminal.terminal }).execute(run);
    const existing = await this.find(run);
    await this.waitForPane(run, existing?.address ?? (await this.open(run)));
  }

  private async find(run: CommandRunner): Promise<Terminal | undefined> {
    const found = await new TerminalFind({
      labels: { "cody.mux.view": this.viewKey },
    }).execute(run);
    check(found.length <= 1, "Multiple attachment terminals claim this view");
    return found[0];
  }

  private async open(run: CommandRunner): Promise<string> {
    try {
      return await new TerminalRun({
        command: this.terminal,
        ...(this.parent && { parentId: this.parent }),
        name: this.name,
        labels: {
          "cody.mux.view": this.viewKey,
          "cody.mux.session": this.terminal.terminal,
          "herdr.space": this.space,
          "herdr.tab": this.tab,
        },
      }).execute(run);
    } catch (error) {
      // A lost response or concurrent name collision can hide an existing client.
      const found = await this.find(run).catch(() => undefined);
      if (found) return found.address;
      throw new HerdrLaunchError(
        launchWasRejected(error) ? "not-started" : "unknown",
        error,
      );
    }
  }

  private async waitForPane(run: CommandRunner, id: string): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const topology = await new AppList().execute(run);
      const space = topology.spaces.find(
        (space) => space.id === this.space && space.machine == null,
      );
      const tab = space?.tabs.find((tab) => tab.id === this.tab);
      const hasPane = tab?.terminals.some(
        (entry) => entry.terminal === id && entry.pane,
      );

      if (hasPane) return;

      await sleep(100);
    }
    throw new MuxPresentationUnavailableError(
      "Attachment placement remains unconfirmed; retry reconciles the existing client",
    );
  }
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
  /** Session from which the mux was invoked, when known. */
  readonly currentSession = process.env.HC_TERMINAL_ID as SessionId | undefined;
  /** Desktop presentation capability, absent in headless mode. */
  declare readonly show?: NonNullable<Mux["show"]>;
  /** Native JSON command executor. */
  private readonly run: CommandRunner;

  constructor(options: HerdrMuxOptions) {
    this.run = options.command ?? execute;
    if (!options.headless)
      this.show = async (session, optionsForShow) => {
        check(
          typeof session === "string" && localId(session),
          "A local Herdr session ID is required",
        );
        const group = optionsForShow?.group
          ? { ...optionsForShow.group }
          : undefined;
        if (group)
          check(
            typeof group.key === "string" &&
              Boolean(group.key.trim()) &&
              !group.key.includes("\0") &&
              typeof group.title === "string" &&
              Boolean(group.title.trim()) &&
              !group.title.includes("\0"),
            "A nonempty group key and title are required",
          );
        const space = await new AppStatus().execute(this.run);
        const tab = stableId(
          "mux",
          space,
          JSON.stringify(group ? ["group", group.key] : ["session", session]),
        );
        const attachment = new HerdrAttachment(
          new HcAttach(session, options.hcExecutable),
          space,
          tab,
          optionsForShow?.parent,
          optionsForShow?.title,
        );
        await attachment.ensureVisible(this.run);
        await new TabRename({
          id: tab,
          name: group?.title ?? `Session ${session}`,
        }).execute(this.run);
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
    return terminals.some(t => t.address === session && t.state === "live");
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
      requestedLines = Math.min(
        requestedLines * 2,
        MAX_HISTORY_LINES,
      );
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
