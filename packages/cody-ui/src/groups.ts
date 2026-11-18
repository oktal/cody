import {
  buildContextEntries,
  type AgentToolResult,
  type SessionEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";

type Message = SessionMessageEntry["message"];
export interface Result {
  content: AgentToolResult<unknown>["content"];
  details?: unknown;
}
export type Status = "pending" | "running" | "success" | "error" | "incomplete";
export interface Member {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: Status;
  group: Member[];
  result?: Result;
}
export const groupedTools: Record<string, true> = {
  read: true,
  bash: true,
  powershell: true,
  grep: true,
  find: true,
  ls: true,
};

/** Only top-level transcript calls enter this index; nested execution events never add members. */
export class Groups {
  readonly members = new Map<string, Member>();
  private openGroup: Member[] | undefined;
  private processedTextBlockIndices = new Set<number>();

  private readonly supports: (name: string) => boolean;
  private readonly consecutive: boolean;

  constructor(supports: (name: string) => boolean, consecutive: boolean) {
    this.supports = supports;
    this.consecutive = consecutive;
  }

  rebuildFromBranch(entries: readonly SessionEntry[]): void {
    this.members.clear();
    this.openGroup = undefined;
    this.beginMessage();
    // Pi prepends the latest compaction for model context. Filter the raw branch
    // instead so grouping follows the transcript's chronological summary boundary.
    const visible = new Set(
      buildContextEntries(entries.slice()).map((entry) => entry.id),
    );
    for (const entry of entries) {
      if (!visible.has(entry.id)) continue;
      if (entry.type === "message") {
        if (entry.message.role === "assistant") this.beginMessage();
        this.observeMessage(entry.message, "history");
      } else if (
        entry.type === "compaction" ||
        entry.type === "branch_summary" ||
        (entry.type === "custom_message" && entry.display)
      )
        this.openGroup = undefined;
    }
  }

  beginMessage(): void {
    this.processedTextBlockIndices.clear();
  }

  private splitGroupBefore(member: Member): void {
    const position = member.group.indexOf(member);
    if (position <= 0) return;
    const suffix = member.group.splice(position);
    for (const row of suffix) row.group = suffix;
  }

  observeMessage(message: Message, source: "live" | "history" = "live"): void {
    if (message.role === "toolResult") {
      this.recordFinalResult(message.toolCallId, message, {
        isError: message.isError,
      });
      return;
    }
    if (message.role === "system") return;
    if (message.role !== "assistant") {
      this.openGroup = undefined;
      return;
    }
    message.content.forEach((block, index) => {
      if (block.type !== "toolCall") {
        if (block.type === "text" && block.text.trim()) {
          if (!this.processedTextBlockIndices.has(index)) {
            // Providers may fill an earlier text block after streaming later tool calls.
            // Split only that group's suffix, not the whole transcript.
            const following = message.content
              .slice(index + 1)
              .find(
                (next) => next.type === "toolCall" && this.members.has(next.id),
              );
            const member =
              following?.type === "toolCall"
                ? this.members.get(following.id)
                : undefined;
            if (member) this.splitGroupBefore(member);
            this.processedTextBlockIndices.add(index);
          }
          this.openGroup = undefined;
        }
        return;
      }
      const existing = this.members.get(block.id);
      if (existing) {
        existing.args = block.arguments;
        this.openGroup = existing.group;
        return;
      }
      if (!groupedTools[block.name] || !this.supports(block.name)) {
        this.openGroup = undefined;
        return;
      }
      const group = this.consecutive ? (this.openGroup ?? []) : [];
      const member: Member = {
        id: block.id,
        name: block.name,
        args: block.arguments,
        status: source === "live" ? "pending" : "incomplete",
        group,
      };
      group.push(member);
      this.members.set(block.id, member);
      this.openGroup = group;
    });
  }

  start(id: string): void {
    const member = this.members.get(id);
    if (member) member.status = "running";
  }

  recordPartialResult(id: string, result: Result): void {
    this.updateResult(id, result, "running");
  }

  recordFinalResult(
    id: string,
    result: Result,
    { isError }: { isError: boolean },
  ): void {
    this.updateResult(id, result, isError ? "error" : "success");
  }

  private updateResult(id: string, result: Result, status: Status): void {
    const member = this.members.get(id);
    if (!member) return;
    member.result = result;
    member.status = status;
  }

  exclude(name: string): void {
    const affected = new Set(
      [...this.members.values()]
        .filter((member) => member.name === name)
        .map((member) => member.group),
    );
    for (const group of affected) {
      let segment: Member[] = [];
      for (const member of group) {
        if (member.name === name) {
          this.members.delete(member.id);
          segment = [];
        } else {
          member.group = segment;
          segment.push(member);
        }
      }
      if (this.openGroup === group)
        this.openGroup = segment.length ? segment : undefined;
    }
  }

  settle(): void {
    for (const member of this.members.values()) {
      if (member.status === "running" || member.status === "pending")
        member.status = "incomplete";
    }
  }
}

export function groupSummary(members: readonly Member[]): string {
  const counts = new Map<string, number>();
  const states = {
    pending: 0,
    running: 0,
    success: 0,
    error: 0,
    incomplete: 0,
  };
  for (const member of members) {
    counts.set(member.name, (counts.get(member.name) ?? 0) + 1);
    states[member.status]++;
  }
  const descriptions: Record<string, [string, string, string]> = {
    read: ["Read", "file", "files"],
    bash: ["Ran", "command", "commands"],
    powershell: ["Ran", "PowerShell command", "PowerShell commands"],
    grep: ["Searched", "pattern", "patterns"],
    find: ["Found", "file pattern", "file patterns"],
    ls: ["Listed", "directory", "directories"],
  };
  const tools = [...counts]
    .map(([name, count]) => {
      const [verb, singular, plural] = descriptions[name] ?? [
        name,
        "call",
        "calls",
      ];
      return `${verb} ${count} ${count === 1 ? singular : plural}`;
    })
    .join(" · ");
  const status = [
    states.running && `${states.running} active`,
    states.pending && `${states.pending} pending`,
    states.error && `${states.error} failed`,
    states.incomplete && `${states.incomplete} missing result`,
    states.success && `${states.success} done`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${tools} — ${status}`;
}
