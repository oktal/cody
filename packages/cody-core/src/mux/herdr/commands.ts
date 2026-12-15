import { execFile } from "node:child_process";
import type { CommandSpec, SessionId } from "../index.ts";

/** Executes a native command with optional stdin text and decodes its JSON reply. */
export type CommandRunner = (
  program: string,
  argv: string[],
  input?: string,
) => Promise<unknown>;

/** A native command invocation with typed arguments and a decoded result. */
export abstract class NativeCommand<Args, Result> {
  /** Arguments of this invocation. */
  readonly args: Args;
  constructor(args: Args) {
    this.args = args;
  }
  abstract execute(run: CommandRunner): Promise<Result>;
}

/** A native executable that could not spawn before any request was delivered. */
export class NativeCommandNotStartedError extends Error {
  constructor(program: string, cause: unknown) {
    super(`Could not start ${program}`, { cause });
    this.name = "NativeCommandNotStartedError";
  }
}

/** A structured core rejection that may follow a partial mutation. */
export class HerdrRpcError extends Error {
  /** Native error category, when supplied. */
  readonly kind: string | undefined;
  constructor(method: string, error: unknown) {
    super(`Herdr ${method} failed: ${JSON.stringify(error)}`);
    this.name = "HerdrRpcError";
    const kind = (error as { data?: { kind?: unknown } } | null)?.data?.kind;
    this.kind = typeof kind === "string" ? kind : undefined;
  }
}

/** Runs without a shell; stdin EOF ends a plain-mode hc connect request. */
export const execute: CommandRunner = (program, argv, input) =>
  new Promise((resolve, reject) => {
    let spawned = false;
    const child = execFile(
      program,
      argv,
      { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, shell: false },
      (error, stdout) => {
        if (error)
          return reject(
            spawned ? error : new NativeCommandNotStartedError(program, error),
          );
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(error);
        }
      },
    );
    child.once("spawn", () => {
      spawned = true;
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function rpc(
  run: CommandRunner,
  method: string,
  params: unknown,
): Promise<unknown> {
  const reply = (await run(
    "hc",
    ["connect"],
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n",
  )) as {
    jsonrpc?: unknown;
    id?: unknown;
    result?: unknown;
    error?: { code?: unknown; message?: unknown };
  } | null;
  check(
    reply?.jsonrpc === "2.0" && reply.id === 1,
    `Herdr ${method} returned an invalid RPC reply`,
  );
  if (reply.error !== undefined) {
    check(
      !("result" in reply) &&
        reply.error !== null &&
        Number.isInteger(reply.error.code) &&
        typeof reply.error.message === "string",
      `Herdr ${method} returned an invalid RPC reply`,
    );
    throw new HerdrRpcError(method, reply.error);
  }
  check("result" in reply, `Herdr ${method} returned no result`);
  return reply.result;
}

/** A local core terminal and its launch metadata. */
export interface Terminal {
  /** Stable core address. */
  address: string;
  /** Program lifecycle state. */
  state: string;
  /** Parent terminal address. */
  parent?: string | null;
  /** Attached metadata. */
  labels: Record<string, string>;
  /** Launch working directory. */
  cwd?: string;
  /** Original executable and literal arguments. */
  argv?: string[];
  /** Unique live-terminal name. */
  name?: string | null;
  /** Application identity and activity reported by the program. */
  status?: Partial<Record<"app" | "state", string>> | null;
}

/** Desktop spaces, tabs and terminal placements. */
export interface Topology {
  /** Spaces in the window. */
  spaces: {
    /** Space identifier. */
    id: string;
    /** Remote machine; absent or null locally. */
    machine?: string | null;
    /** Tabs in the space. */
    tabs: {
      /** Tab identifier. */
      id: string;
      /** Terminal placements in the tab. */
      terminals: {
        /** Core terminal address. */
        terminal: string;
        /** Desktop pane identifier. */
        pane?: string;
      }[];
    }[];
  }[];
}

/** An identifier accepted by a native target command. */
interface Target {
  /** Native target identifier. */
  id: string;
}

/** Whether an address identifies a local core terminal. */
export function localId(id: string): boolean {
  return /^t[0-9a-z]+$/.test(id);
}

/** Reads and verifies a live terminal. */
export class TerminalGet extends NativeCommand<Target, Terminal> {
  async execute(run: CommandRunner): Promise<Terminal> {
    const t = (await run("hc", ["get", this.args.id, "--json"])) as Terminal;
    check(
      t?.address === this.args.id &&
        t.state === "live" &&
        t.labels &&
        typeof t.labels === "object",
      `Terminal ${this.args.id} is not live or could not be verified`,
    );
    return t;
  }
}

/** Lifecycle facts for a terminal, including one whose program has finished. */
export interface TerminalState {
  /** Stable core address. */
  address: string;
  /** Actual program lifecycle, independent of application-reported activity. */
  state: "live" | "finished";
  /** Program exit code, absent when termination did not produce one. */
  exit_code?: number | null;
  /** Backend explanation of termination. */
  reason?: string | null;
  /** Recovery fidelity of the terminal screen and history. */
  screen: string;
}

/** Reads lifecycle facts without requiring the terminal to remain live. */
export class TerminalInspect extends NativeCommand<Target, TerminalState> {
  async execute(run: CommandRunner): Promise<TerminalState> {
    const terminal = (await rpc(run, "terminal.get", {
      terminal: this.args.id,
    })) as TerminalState;
    check(
      terminal?.address === this.args.id &&
        (terminal.state === "live" || terminal.state === "finished") &&
        typeof terminal.screen === "string",
      "Invalid terminal lifecycle response",
    );
    return terminal;
  }
}

/** Recovered screen and requested scrollback, rather than a raw output transcript. */
export interface TerminalHistory {
  /** Combined rendered text. */
  text: string;
  /** Whether all requested text was recovered. */
  complete: boolean;
}

/** Reads bounded scrollback together with the terminal screen, even after exit. */
export class TerminalRead extends NativeCommand<
  Target & { lines: number },
  TerminalHistory
> {
  async execute(run: CommandRunner): Promise<TerminalHistory> {
    const result = (await rpc(run, "terminal.read", {
      terminal: this.args.id,
      lines: this.args.lines,
    })) as TerminalHistory;
    check(
      typeof result?.text === "string" && typeof result.complete === "boolean",
      "Invalid terminal history response",
    );
    return result;
  }
}

/** Lists core terminal identities and lifecycle states. */
export class TerminalList extends NativeCommand<
  void,
  Pick<Terminal, "address" | "state">[]
> {
  async execute(run: CommandRunner) {
    const result = (await run("hc", ["ls", "--json"])) as {
      terminals: Terminal[];
    };
    check(Array.isArray(result?.terminals), "Herdr returned no terminal list");
    return result.terminals;
  }
}

/** A literal hc invocation attaching to one existing session; it does not run itself. */
export class HcAttach implements CommandSpec {
  /** Underlying interactive session. */
  readonly terminal: SessionId;
  /** hc executable resolved by the core. */
  readonly executable: string;
  /** Literal attachment arguments. */
  readonly args: string[];
  /** Working directory for the disposable client. */
  readonly cwd = process.cwd();
  constructor(terminal: SessionId, executable = "hc") {
    this.terminal = terminal;
    this.executable = executable;
    this.args = ["attach", terminal];
  }
}

/** A detached program launch with optional native identity and metadata. */
export interface LaunchTerminalParameters {
  /** Executable, literal arguments, environment and working directory. */
  command: CommandSpec;
  /** Parent terminal; absent launches have no parent. */
  parentId?: string;
  /** Attached metadata. */
  labels?: Record<string, string>;
  /** Name reserved atomically among live terminals. */
  name?: string;
  /** Preserves the existing thread backend's CLI launch protocol. */
  cli?: boolean;
}

/** Starts a detached terminal, normally using structured RPC rather than CLI inference. */
export class TerminalRun extends NativeCommand<
  LaunchTerminalParameters,
  string
> {
  async execute(run: CommandRunner): Promise<string> {
    const { command, parentId, labels = {}, name, cli } = this.args;
    const argv = [command.executable, ...(command.args ?? [])];
    const result = cli
      ? await run("hc", [
          "run",
          "--bg",
          "--json",
          ...(parentId ? ["--parent", parentId] : ["--no-parent"]),
          "--outlive-parent",
          "--no-notify",
          "--cwd",
          command.cwd,
          ...Object.entries(labels).flatMap(([k, v]) => [
            "--label",
            `${k}=${v}`,
          ]),
          "--",
          ...argv,
        ])
      : await rpc(run, "terminal.run", {
          argv,
          cwd: command.cwd,
          env: command.env ?? {},
          labels,
          ...(name === undefined ? {} : { name }),
          ...(parentId ? { parent: parentId } : { no_parent: true }),
          outlive_parent: true,
          no_notify: true,
          wait: false,
        });
    const id = (result as { address?: unknown } | null)?.address;
    check(
      typeof id === "string" && localId(id),
      "Launch returned no local terminal ID",
    );
    return id;
  }
}

/** Finds live local terminals carrying every requested label. */
export class TerminalFind extends NativeCommand<
  { labels: Record<string, string> },
  Terminal[]
> {
  async execute(run: CommandRunner): Promise<Terminal[]> {
    const result = (await rpc(run, "terminal.list", this.args)) as {
      terminals?: Terminal[];
    } | null;
    check(Array.isArray(result?.terminals), "Herdr returned no terminal list");
    return result.terminals.filter(
      (t) => t.state === "live" && localId(t.address),
    );
  }
}

/** Ends a program independently of desktop placement. */
export class TerminalKill extends NativeCommand<Target, void> {
  async execute(run: CommandRunner): Promise<void> {
    await rpc(run, "terminal.kill", { terminal: this.args.id });
  }
}

/** Sets one metadata value on a terminal. */
export class TerminalLabel extends NativeCommand<
  Target & { key: string; value: string },
  void
> {
  async execute(run: CommandRunner): Promise<void> {
    const { id, key, value } = this.args;
    await run("hc", ["label", id, `${key}=${value}`, "--json"]);
  }
}

/** Reads the current local space directly from desktop status. */
export class AppStatus extends NativeCommand<void, string> {
  async execute(run: CommandRunner): Promise<string> {
    const status = (await run("herdr-app", ["status"])) as {
      space?: unknown;
    } | null;
    check(
      typeof status?.space === "string" &&
        Boolean(status.space) &&
        !status.space.includes("/"),
      "No current local Herdr space",
    );
    return status.space;
  }
}

/** Reads desktop terminal placements. */
export class AppList extends NativeCommand<void, Topology> {
  async execute(run: CommandRunner): Promise<Topology> {
    const topology = (await run("herdr-app", ["ls"])) as Topology;
    check(Array.isArray(topology?.spaces), "Herdr returned no space list");
    return topology;
  }
}

/** An acknowledged desktop action with typed arguments. */
export abstract class AppAction<Args> extends NativeCommand<Args, void> {
  protected abstract readonly name: string;
  async execute(run: CommandRunner): Promise<void> {
    const reply = (await run("herdr-app", [
      "do",
      this.name,
      JSON.stringify(this.args),
    ])) as { ok?: boolean; error?: unknown };
    check(
      reply && !reply.error && reply.ok !== false,
      `Herdr ${this.name} was not confirmed`,
    );
  }
}

/** Renames an existing tab. */
export class TabRename extends AppAction<Target & { name: string }> {
  protected readonly name = "tab.rename";
}
/** Selects an existing space. */
export class SpaceSelect extends AppAction<Target> {
  protected readonly name = "space.select";
}
/** Selects an existing tab. */
export class TabSelect extends AppAction<Target> {
  protected readonly name = "tab.select";
}
/** Focuses the pane displaying a terminal. */
export class PaneFocus extends AppAction<{ terminal: string }> {
  protected readonly name = "pane.focus";
}
/** Closes a pane and ends its hosted program, not any session it attaches to. */
export class PaneClose extends AppAction<{ pane: string }> {
  protected readonly name = "pane.close";
}
