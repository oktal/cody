import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ThreadLaunchNotStartedError,
  type OpenThreadParameters,
  type ThreadApi,
} from "./index.ts";

export type CommandRunner = (
  program: string,
  argv: string[],
) => Promise<unknown>;

interface HerdrCommand<Args, Result> {
  readonly args: Args;
  execute(run: CommandRunner): Promise<Result>;
}

abstract class NativeCommand<Args, Result>
  implements HerdrCommand<Args, Result>
{
  readonly args: Args;

  constructor(args: Args) {
    this.args = args;
  }

  abstract execute(run: CommandRunner): Promise<Result>;
}

const execute: CommandRunner = (program, argv) =>
  new Promise((resolve, reject) => {
    execFile(
      program,
      argv,
      { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, shell: false },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(error);
        }
      },
    );
  });

interface Terminal {
  address: string;
  state: string;
  parent?: string | null;
  labels: Record<string, string>;
  status?: { app?: string; state?: string } | null;
}

interface Topology {
  spaces: {
    id: string;
    machine?: string | null;
    tabs: {
      id: string;
      terminals: { terminal: string; pane?: string }[];
    }[];
  }[];
}

/** Settings for opening threads in Herdr. */
export interface HerdrBackendOptions {
  command?: CommandRunner;
  terminalId?: string;
  /** Cody package to load in the new thread. */
  codyPackageRoot?: string;
  attempts?: number;
  pause?: () => Promise<void>;
}

function localId(id: string): boolean {
  return /^t[0-9a-z]+$/.test(id);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

interface TabLocation {
  spaceId: string;
  tabId: string;
}

function placements(topology: Topology, terminal: string): TabLocation[] {
  return topology.spaces
    .filter((s) => s.machine == null)
    .flatMap((space) =>
      space.tabs.flatMap((tab) =>
        tab.terminals
          .filter((t) => t.terminal === terminal)
          .map(() => ({ spaceId: space.id, tabId: tab.id })),
      ),
    );
}

async function isCodyPackageRoot(directory: string): Promise<boolean> {
  let manifest;
  try {
    manifest = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`Could not read the package manifest in ${directory}.`, {
      cause: error,
    });
  }
  if (manifest?.name !== "cody") return false;
  check(
    Array.isArray(manifest.pi?.extensions) &&
      manifest.pi.extensions.length > 0 &&
      manifest.pi.extensions.every(
        (entry: unknown) => typeof entry === "string" && entry.trim(),
      ),
    `The Cody package in ${directory} does not declare its Pi extensions.`,
  );
  for (const extension of manifest.pi.extensions as string[]) {
    try {
      const entry = await stat(join(directory, extension));
      check(
        entry.isFile() || entry.isDirectory(),
        "Not an extension file or directory",
      );
    } catch (error) {
      throw new Error(
        `The Cody extension ${extension} is unavailable in ${directory}.`,
        { cause: error },
      );
    }
  }
  return true;
}

/** Finds the Cody package containing the given directory. */
export async function findCodyPackageRoot(
  startDirectory: string,
): Promise<string> {
  let directory: string;
  try {
    directory = await realpath(startDirectory);
  } catch (error) {
    throw new Error(
      `The Cody extension directory ${startDirectory} is unavailable.`,
      { cause: error },
    );
  }
  for (;;) {
    if (await isCodyPackageRoot(directory)) return directory;
    const parent = dirname(directory);
    check(
      parent !== directory,
      "Could not find the Cody package containing this thread extension.",
    );
    directory = parent;
  }
}

interface LaunchTerminalParameters {
  parentId: string;
  cwd: string;
  labels: Record<string, string>;
  argv: string[];
}

type TerminalGetArgs = {
  id: string;
};

class TerminalGet extends NativeCommand<TerminalGetArgs, Terminal> {
  async execute(run: CommandRunner): Promise<Terminal> {
    const { id } = this.args;
    const terminal = (await run("hc", ["get", id, "--json"])) as Terminal;
    check(
      terminal.address === id &&
        terminal.state === "live" &&
        terminal.labels &&
        typeof terminal.labels === "object",
      `Terminal ${id} is not live or could not be verified`,
    );
    return terminal;
  }
}

type TerminalSummary = Pick<Terminal, "address" | "state">;

class TerminalList extends NativeCommand<void, TerminalSummary[]> {
  async execute(run: CommandRunner): Promise<TerminalSummary[]> {
    const list = (await run("hc", ["ls", "--json"])) as {
      terminals: TerminalSummary[];
    };
    check(Array.isArray(list?.terminals), "Herdr returned no terminal list");
    return list.terminals;
  }
}

class TerminalRun extends NativeCommand<LaunchTerminalParameters, string> {
  async execute(run: CommandRunner): Promise<string> {
    const { parentId, cwd, labels, argv } = this.args;
    const launched = (await run("hc", [
      "run",
      "--bg",
      "--json",
      "--parent",
      parentId,
      "--outlive-parent",
      "--no-notify",
      "--cwd",
      cwd,
      ...Object.entries(labels).flatMap(([key, value]) => [
        "--label",
        `${key}=${value}`,
      ]),
      "--",
      ...argv,
    ])) as { address: string };
    check(
      typeof launched.address === "string" && localId(launched.address),
      "Launch returned no local terminal ID",
    );
    return launched.address;
  }
}

type TerminalLabelArgs = {
  id: string;
  key: string;
  value: string;
};

class TerminalLabel extends NativeCommand<TerminalLabelArgs, void> {
  async execute(run: CommandRunner): Promise<void> {
    const { id, key, value } = this.args;
    await run("hc", ["label", id, `${key}=${value}`, "--json"]);
  }
}

async function listLiveTerminals(run: CommandRunner): Promise<Terminal[]> {
  const list = await new TerminalList().execute(run);
  return Promise.all(
    list
      .filter((t) => t.state === "live" && localId(t.address))
      .map((t) => new TerminalGet({ id: t.address }).execute(run)),
  );
}

class AppList extends NativeCommand<void, Topology> {
  async execute(run: CommandRunner): Promise<Topology> {
    const topology = (await run("herdr-app", ["ls"])) as Topology;
    check(Array.isArray(topology?.spaces), "Herdr returned no space list");
    return topology;
  }
}

abstract class AppAction<Args> extends NativeCommand<Args, void> {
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

type TabRenameArgs = {
  id: string;
  name: string;
};

class TabRename extends AppAction<TabRenameArgs> {
  protected readonly name = "tab.rename";
}

type SpaceSelectArgs = {
  id: string;
};

class SpaceSelect extends AppAction<SpaceSelectArgs> {
  protected readonly name = "space.select";
}

type TabSelectArgs = {
  id: string;
};

class TabSelect extends AppAction<TabSelectArgs> {
  protected readonly name = "tab.select";
}

type PaneFocusArgs = {
  terminal: string;
};

class PaneFocus extends AppAction<PaneFocusArgs> {
  protected readonly name = "pane.focus";
}

class PaneClose extends AppAction<{ pane: string }> {
  protected readonly name = "pane.close";
}

async function focusTab(
  run: CommandRunner,
  tab: TabLocation,
  terminal: string,
) {
  await new SpaceSelect({ id: tab.spaceId }).execute(run);
  await new TabSelect({ id: tab.tabId }).execute(run);
  await new PaneFocus({ terminal }).execute(run);
}

interface PiLaunch {
  threadId: string;
  argv: string[];
}

async function preparePiLaunch(
  input: OpenThreadParameters,
  packageRoot?: string,
): Promise<PiLaunch> {
  check(
    isAbsolute(input.sessionFile) && isAbsolute(input.cwd),
    "The saved conversation and working directory must have absolute paths.",
  );
  check(
    input.parentSessionId && input.title.trim() && !input.title.includes("\0"),
    "Parent session and title are required",
  );
  check(
    (await stat(input.cwd)).isDirectory(),
    "Working directory does not exist",
  );
  let codyPackageRoot: string;
  if (packageRoot !== undefined) {
    check(
      isAbsolute(packageRoot),
      "The Cody package directory must have an absolute path.",
    );
    check(
      await isCodyPackageRoot(packageRoot),
      `No Cody package was found in ${packageRoot}.`,
    );
    codyPackageRoot = await realpath(packageRoot);
  } else {
    codyPackageRoot = await findCodyPackageRoot(
      dirname(fileURLToPath(import.meta.url)),
    );
  }
  const header = JSON.parse(
    (await readFile(input.sessionFile, "utf8")).split(/\r?\n/, 1)[0]!,
  );
  check(
    header.type === "session" &&
      typeof header.id === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(header.id),
    "Prepared file has no valid Pi session header",
  );
  const threadId: string = header.id;
  check(
    threadId !== input.parentSessionId && header.cwd === input.cwd,
    "Prepared session identity or working directory does not match",
  );
  const manifest = JSON.parse(
    await readFile(join(codyPackageRoot, "package.json"), "utf8"),
  );
  check(
    typeof manifest.bin?.cody === "string",
    "Cody package has no CLI entry.",
  );
  const entry = join(codyPackageRoot, manifest.bin.cody);
  check((await stat(entry)).isFile(), "The Cody CLI entry is unavailable.");
  return {
    threadId,
    argv: [process.execPath, entry, "--session", input.sessionFile],
  };
}

interface OpenContext {
  run: CommandRunner;
  caller: string | undefined;
  packageRoot: string | undefined;
  attempts: number;
  pause: () => Promise<void>;
}

class HerdrThreadApi implements ThreadApi {
  private readonly context: OpenContext;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly uncertain = new Set<string>();
  private readonly retainedFiles = new Set<string>();

  constructor(context: OpenContext) {
    this.context = context;
  }

  open(input: OpenThreadParameters) {
    const result = this.queue.then(() => this.openThread(input));
    this.queue = result.catch(() => {});
    return result;
  }

  close(threadId: string): Promise<void> {
    const result = this.queue.then(() => this.closeThread(threadId));
    this.queue = result.catch(() => {});
    return result;
  }

  private async closeThread(threadId: string): Promise<void> {
    check(
      typeof threadId === "string" && Boolean(threadId.trim()),
      "A Pi thread ID is required. No pane was closed.",
    );
    const { run, attempts, pause } = this.context;
    const matches = (await listLiveTerminals(run)).filter(
      (terminal) => terminal.labels["threads.id"] === threadId,
    );
    check(
      matches.length === 1,
      "Thread must have exactly one live local terminal. No pane was closed.",
    );
    const terminal = matches[0]!;
    const threadPanes = (await new AppList().execute(run)).spaces
      .filter((space) => space.machine == null)
      .flatMap((space) => space.tabs.flatMap((tab) => tab.terminals))
      .filter((entry) => entry.terminal === terminal.address);
    const pane = threadPanes[0]?.pane;
    check(
      threadPanes.length === 1 &&
        typeof pane === "string" &&
        Boolean(pane.trim()),
      "Thread terminal must map to exactly one local pane. No pane was closed.",
    );
    const current = await new TerminalGet({ id: terminal.address }).execute(
      run,
    );
    check(
      current.labels["threads.id"] === threadId,
      "Thread identity changed. No pane was closed.",
    );
    const latest = await new AppList().execute(run);
    const occupants = latest.spaces
      .flatMap((space) =>
        space.tabs.flatMap((tab) =>
          tab.terminals.map((entry) => ({ space, entry })),
        ),
      )
      .filter(
        ({ entry }) =>
          entry.pane === pane || entry.terminal === terminal.address,
      );
    check(
      occupants.length === 1 &&
        occupants[0]!.space.machine == null &&
        occupants[0]!.entry.pane === pane &&
        occupants[0]!.entry.terminal === terminal.address,
      "Thread pane changed. No pane was closed.",
    );
    // Never retry a close whose reply was lost: the pane may already be gone.
    try {
      await new PaneClose({ pane }).execute(run);
      for (let attempt = 0; attempt < attempts; attempt++) {
        const topology = await new AppList().execute(run);
        if (
          !topology.spaces.some((space) =>
            space.tabs.some((tab) =>
              tab.terminals.some(
                (entry) =>
                  entry.pane === pane || entry.terminal === terminal.address,
              ),
            ),
          )
        )
          return;
        await pause();
      }
      throw new Error("Pane disappearance was not confirmed");
    } catch (error) {
      throw new Error(
        `Thread close outcome unknown (${threadId}). Inspect Herdr before retrying.`,
        { cause: error },
      );
    }
  }

  private async sourceSpace(caller: string, parentSessionId: string) {
    const { run } = this.context;
    const origin = await new TerminalGet({ id: caller }).execute(run);
    check(
      !origin.labels["threads.id"] ||
        origin.labels["threads.id"] === parentSessionId,
      "Source terminal belongs to another Pi session",
    );
    const hosts = placements(await new AppList().execute(run), caller);
    check(
      hosts.length === 1,
      "Initiating terminal has no unique local hosting space",
    );
    return hosts[0]!.spaceId;
  }

  private async labelRoot(caller: string, parentId: string) {
    const { run } = this.context;
    const root = await new TerminalGet({ id: caller }).execute(run);
    check(
      !root.labels["threads.id"] || root.labels["threads.id"] === parentId,
      "Source terminal now belongs to another Pi session",
    );
    if (!root.labels["threads.id"]) {
      await new TerminalLabel({
        id: caller,
        key: "threads.id",
        value: parentId,
      }).execute(run);
      const updated = await new TerminalGet({ id: caller }).execute(run);
      check(
        updated.labels["threads.id"] === parentId,
        `Label threads.id on ${caller} was not confirmed`,
      );
    }
  }

  private async getOrLaunchChild(
    input: OpenThreadParameters,
    launch: PiLaunch,
    caller: string,
    space: string,
  ) {
    const { run } = this.context;
    const { threadId, argv } = launch;
    const live = await listLiveTerminals(run);
    const matches = live.filter((t) => t.labels["threads.id"] === threadId);
    if (matches.length) {
      this.retainedFiles.add(input.sessionFile);
    }
    check(matches.length <= 1, "Child session has multiple live terminals");
    let child = matches[0];
    const reused = Boolean(child);
    if (child) {
      check(
        child.parent === caller,
        "Child session is already open under another parent",
      );
    } else {
      if (this.uncertain.has(threadId)) {
        this.retainedFiles.add(input.sessionFile);
        throw new Error(
          "Previous launch outcome is unknown; inspect native state before retrying",
        );
      }
      // A missing launch reply does not mean the child failed to start.
      this.uncertain.add(threadId);
      this.retainedFiles.add(input.sessionFile);
      const id = await new TerminalRun({
        parentId: caller,
        cwd: input.cwd,
        labels: { "threads.id": threadId, "herdr.space": space },
        argv,
      }).execute(run);
      child = await new TerminalGet({ id }).execute(run);
    }
    check(
      child.parent === caller && child.labels["threads.id"] === threadId,
      "Child parent or session label was not confirmed",
    );
    return { child, reused };
  }

  private async waitForTab(
    child: Terminal,
    space: string,
    reused: boolean,
  ): Promise<TabLocation> {
    const { run, attempts, pause } = this.context;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const found = placements(await new AppList().execute(run), child.address);
      check(
        found.length <= 1 && (!found.length || found[0]!.spaceId === space),
        "Child appeared outside its source space",
      );
      const state = await new TerminalGet({ id: child.address }).execute(run);
      check(
        reused ||
          (state.status?.state !== "blocked" &&
            state.status?.state !== "error"),
        "Child Pi startup needs attention",
      );
      if (
        found.length &&
        (reused ||
          (state.status?.app === "pi" &&
            ["idle", "done"].includes(state.status.state ?? "")))
      ) {
        return found[0]!;
      }
      await pause();
    }
    throw new Error("Child launch or native tab placement remains unconfirmed");
  }

  private async openThread(input: OpenThreadParameters) {
    const { run, caller, packageRoot } = this.context;
    let threadId = "";
    try {
      check(
        typeof caller === "string" && localId(caller),
        "HC_TERMINAL_ID must identify the initiating local terminal",
      );
      const launch = await preparePiLaunch(input, packageRoot);
      threadId = launch.threadId;
      const space = await this.sourceSpace(caller, input.parentSessionId);
      const { child, reused } = await this.getOrLaunchChild(
        input,
        launch,
        caller,
        space,
      );
      const tab = await this.waitForTab(child, space, reused);
      await new TabRename({ id: tab.tabId, name: input.title }).execute(run);
      await this.labelRoot(caller, input.parentSessionId);
      await focusTab(run, tab, child.address);
      this.uncertain.delete(threadId);
      return { threadId, backendInfo: `Herdr terminal: ${child.address}` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (!this.retainedFiles.has(input.sessionFile))
        throw new ThreadLaunchNotStartedError(detail);
      throw new Error(
        `Thread open outcome may be partial (${threadId}). Saved session retained; inspect Herdr before retrying. ${detail}`,
        { cause: error },
      );
    }
  }
}

/** Creates an API for opening and closing Pi thread panes in Herdr. */
export function createHerdrThreadApi(
  options: HerdrBackendOptions = {},
): ThreadApi {
  return new HerdrThreadApi({
    run: options.command ?? execute,
    caller: options.terminalId ?? process.env.HC_TERMINAL_ID,
    packageRoot: options.codyPackageRoot,
    attempts: options.attempts ?? 100,
    pause:
      options.pause ??
      (() => new Promise((resolve) => setTimeout(resolve, 100))),
  });
}
