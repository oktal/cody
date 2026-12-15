import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { MuxGroup, SessionId } from "../index.ts";
import {
  AppList,
  HcAttach,
  TabRename,
  TerminalFind,
  TerminalGet,
  TerminalRun,
  type CommandRunner,
  type Terminal,
} from "./commands.ts";
import { HerdrLaunchError, launchWasRejected } from "./launch.ts";

const PANE_POLL_ATTEMPTS = 100;
const PANE_POLL_INTERVAL_MS = 100;

const SESSION_LABEL = "cody.mux.session";
const SPACE_LABEL = "herdr.space";
const TAB_LABEL = "herdr.tab";

const TAB_ID_PREFIX = "mux-";
const TAB_HASH_LENGTH = 28;

const HC_NAME_MAX_LENGTH = 32;
const FALLBACK_TASK_NAME = "task";

/** A presentation request that cannot be fulfilled in the current desktop space. */
export class MuxPresentationUnavailableError extends Error {
  override name = "MuxPresentationUnavailableError";
}

/** A tab and the attachments that present its sessions in one local Herdr space. */
export class HerdrGroup {
  private readonly run: CommandRunner;
  private readonly space: string;
  private readonly tab: string;
  private readonly title: string;
  private readonly representative: SessionId | undefined;
  private readonly hc: string | undefined;

  constructor(
    run: CommandRunner,
    space: string,
    group: MuxGroup | undefined,
    session: SessionId,
    hc?: string,
  ) {
    this.run = run;
    this.space = space;
    this.hc = hc;
    this.title = group?.title ?? `Session ${session}`;
    this.representative = group?.session;
    this.tab = tabId(
      space,
      group ? ["group", group.key] : ["session", session],
    );
  }

  // Y-ADR: Keep native parenting inside the Herdr backend.
  // In the context of grouped sessions in Herdr’s Agents sidebar,
  // faced with the need to parent visible attachments rather than the programs they display,
  // we decided to attach each member under the group’s visible root,
  // rather than expose Herdr parent IDs through Mux,
  // to let callers describe membership without knowing the desktop layout,
  // accepting that the backend must rediscover the visible root after tab closure.
  async show(session: SessionId, title?: string): Promise<void> {
    const root = this.representative;
    const parent = root && (await this.attach(root, this.title));
    if (session !== root) await this.attach(session, title, parent);
    await new TabRename({ id: this.tab, name: this.title }).execute(this.run);
  }

  private async attach(
    session: SessionId,
    title?: string,
    parent?: string,
  ): Promise<string> {
    const labels = {
      [SESSION_LABEL]: session,
      [SPACE_LABEL]: this.space,
      [TAB_LABEL]: this.tab,
    };
    await new TerminalGet({ id: session }).execute(this.run);
    const address =
      (await this.find(labels)) ??
      (await this.open(session, labels, title, parent));
    const view = await this.waitForPane(address);
    if (
      Object.entries(labels).some(
        ([key, value]) => view.labels[key] !== value,
      ) ||
      (view.parent ?? undefined) !== parent
    )
      throw new MuxPresentationUnavailableError(
        `Attachment moved while presenting ${session}`,
      );
    return address;
  }

  private async find(
    labels: Record<string, string>,
  ): Promise<string | undefined> {
    const views = await new TerminalFind({ labels }).execute(this.run);
    if (views.length > 1)
      throw new MuxPresentationUnavailableError(
        "Multiple attachments claim the same placement",
      );
    return views[0]?.address;
  }

  private async open(
    session: SessionId,
    labels: Record<string, string>,
    title?: string,
    parent?: string,
  ): Promise<string> {
    try {
      return await new TerminalRun({
        command: new HcAttach(session, this.hc),
        name: attachmentName(title || this.tab, session),
        labels,
        ...(parent && { parentId: parent }),
      }).execute(this.run);
    } catch (error) {
      // A concurrent launch can win the name, or our own reply can be lost.
      const address = await this.find(labels).catch(() => undefined);
      if (address) return address;
      throw new HerdrLaunchError(
        launchWasRejected(error) ? "not-started" : "unknown",
        error,
      );
    }
  }

  /** A closed attachment cannot acquire a pane, even if the desktop still lists it. */
  private async waitForPane(address: string): Promise<Terminal> {
    for (let attempt = 0; attempt < PANE_POLL_ATTEMPTS; attempt++) {
      const { spaces } = await new AppList().execute(this.run);
      const space = spaces.find(
        (s) => s.id === this.space && s.machine == null,
      );
      const tab = space?.tabs.find((t) => t.id === this.tab);
      const view = await new TerminalGet({ id: address }).execute(this.run);
      if (tab?.terminals.some((t) => t.terminal === address && t.pane))
        return view;
      await sleep(PANE_POLL_INTERVAL_MS);
    }
    throw new MuxPresentationUnavailableError(
      "Attachment placement remains unconfirmed; retry reconciles the existing client",
    );
  }
}

/** Preserves the native tab identity across clients and desktop restarts. */
function tabId(space: string, key: ["session" | "group", string]): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([space, JSON.stringify(key)]))
    .digest("hex");
  return TAB_ID_PREFIX + digest.slice(0, TAB_HASH_LENGTH);
}

/** Shortens the title to fit hc's name limit without truncating the session ID. */
function attachmentName(title: string, session: SessionId): string {
  const slug =
    title
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join("-") ?? FALLBACK_TASK_NAME;
  const suffix = `-${session}`;
  const prefix = slug.slice(0, HC_NAME_MAX_LENGTH - suffix.length);
  return prefix.endsWith("-") ? prefix + session : prefix + suffix;
}
