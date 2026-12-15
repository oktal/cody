import type { Mux, MuxGroup, SessionId } from "cody-core";
import { WorkflowHost } from "./host.ts";

/** The terminal sessions that belong to one run, independent of desktop placement. */
export class WorkflowDisplay {
  private readonly mux: Mux;
  private readonly group: MuxGroup;
  private readonly members = new Map<SessionId, string>();
  private projection: Promise<void> | undefined;

  constructor(mux: Mux, runId: string, name: string) {
    this.mux = mux;
    this.group = { key: runId, title: `wf-${name}` };
  }

  /** Opens the workflow root when the mux supports presentation. */
  async start(logPath: string, cwd: string): Promise<void> {
    if (!this.mux.show) return;
    try {
      const host = new WorkflowHost(logPath, cwd);
      this.group.session = await this.mux.start(host);
      await this.mux.show(this.group.session, { group: this.group });
    } catch (error) {
      console.warn("Could not present the workflow log", error);
    }
  }

  /** Replays membership after a possible tab closure. Concurrent additions join the current pass. */
  async show(session: SessionId, title: string): Promise<void> {
    if (!this.group.session) return;
    this.members.set(session, title);
    return (this.projection ??= Promise.resolve().then(() => this.project()));
  }

  private async project(): Promise<void> {
    // Snapshot one batch at a time: an addition during a pass may follow a tab closure.
    let count: number;
    do {
      count = this.members.size;
      await Promise.all(
        Array.from(this.members, ([session, title]) =>
          this.present(session, title),
        ),
      );
    } while (this.members.size !== count);
    this.projection = undefined;
  }

  private async present(session: SessionId, title: string) {
    try {
      await this.mux.show!(session, { group: this.group, title });
    } catch (error) {
      console.warn(`Could not present ${session}`, error);
    }
  }

  /** Waits for pending views, not for the sessions they display. */
  async finish(): Promise<void> {
    await this.projection;
  }
}
