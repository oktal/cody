import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

export const NODES = [
  "You",
  "Model",
  "Files",
  "Shell",
  "Network",
  "Skills",
  "Compaction",
  "Other tools",
] as const;

export type Outcome =
  | "running"
  | "done"
  | "error"
  | "blocked"
  | "cancelled"
  | "unknown";

export interface LiveEvent {
  id: number;
  node: number;
  label: string;
  parent: number | null;
  start: number;
  end: number | null;
  outcome: Outcome;
  durationMs: number | null;
  historical: boolean;
}

export interface LiveSnapshot {
  id: string;
  title: string;
  model: string | null;
  thinking: string | null;
  contextTokens: number | null;
  contextWindow: number | null;
  contextPercent: number | null;
  usage: {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
    cost: number | null;
  };
  state: string;
  now: number;
  counts: number[];
  events: LiveEvent[];
}

export function clean(value: unknown, limit = 100): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/gu, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/[\ud800-\udfff]/gu, "�");
  // Bound Unicode scalar values, never split a UTF-16 surrogate pair. Rust's
  // JSON decoder rejects lone surrogates, even though JSON.stringify emits them.
  return Array.from(text).slice(0, limit).join("");
}

function object(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function number(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}
const keyFor = (id: string) =>
  `tool:${createHash("sha256").update(id).digest("hex")}`;
const files = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const network = new Set([
  "web_search",
  "web_fetch",
  "fetch_url",
  "http_request",
]);

export function classify(
  name: string,
  args: unknown,
  cwd: string,
  skillPaths: ReadonlySet<string>,
): number {
  if (name === "read") {
    const path = object(args).path;
    if (typeof path === "string" && skillPaths.has(resolve(cwd, path)))
      return 5;
  }
  if (files.has(name)) return 2;
  if (name === "bash" || name === "powershell") return 3;
  if (network.has(name)) return 4;
  return 7;
}

/** Passive, session-local collector. Never changes a prompt, tool or result. */
export class SessionCollector {
  private ctx: ExtensionContext | undefined;
  private epoch: number;
  private sequence = 0;
  private events: LiveEvent[] = [];
  private active = new Map<string, LiveEvent>();
  private recent = new Map<string, number>();
  private counts = Array<number>(8).fill(0);
  private skills = new Set<string>();
  private reasoning: string | null = null;
  private busy = false;
  private waiting = false;
  private compacting = false;
  private closed = false;
  private failed = false;
  private usageDirty = true;
  private usage: LiveSnapshot["usage"] = {
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    cost: null,
  };

  private readonly clock: () => number;
  private lastNow = 0;
  constructor(clock: () => number = Date.now) {
    this.clock = clock;
    this.epoch = clock();
  }

  private now(): number {
    this.lastNow = Math.max(this.lastNow, (this.clock() - this.epoch) / 1000);
    return this.lastNow;
  }

  touch(ctx: ExtensionContext): void {
    this.ctx = ctx;
  }

  setSkills(pi: ExtensionAPI): void {
    this.reasoning = clean(pi.getThinkingLevel()) || null;
    this.skills = new Set(
      pi
        .getCommands()
        .filter((c) => c.source === "skill")
        .map((c) => resolve(c.sourceInfo.path)),
    );
  }

  reset(ctx: ExtensionContext): void {
    this.ctx = ctx;
    this.epoch = this.clock();
    this.lastNow = 0;
    this.sequence = 0;
    this.events = [];
    this.active.clear();
    this.recent.clear();
    this.counts.fill(0);
    this.busy = !ctx.isIdle();
    this.waiting = false;
    this.compacting = false;
    this.closed = false;
    this.failed = false;
    this.usageDirty = true;
    this.replay();
    this.markHistory();
  }

  private prune(): void {
    let finished = this.events.filter((e) => e.end !== null).length;
    this.events = this.events.filter(
      (e) => e.end === null || finished-- <= 128,
    );
    while (this.recent.size > 128)
      this.recent.delete(this.recent.keys().next().value!);
  }

  start(key: string, node: number, label: string, parentKey?: string): void {
    if (this.active.has(key) || this.recent.has(key)) return;
    if (this.active.size >= 256) return; // Bound unfinished work as well as the feed.
    const event: LiveEvent = {
      id: ++this.sequence,
      node,
      label: clean(label),
      parent: parentKey
        ? (this.active.get(parentKey)?.id ?? this.recent.get(parentKey) ?? null)
        : null,
      start: this.now(),
      end: null,
      outcome: "running",
      durationMs: null,
      historical: false,
    };
    this.active.set(key, event);
    this.events.push(event);
    this.counts[node] = (this.counts[node] ?? 0) + 1;
    this.prune();
  }

  finish(
    key: string,
    outcome: Exclude<Outcome, "running">,
    durationMs: number | null = null,
  ): void {
    const event = this.active.get(key);
    if (!event) return;
    event.end = Math.max(event.start, this.now());
    event.outcome = outcome;
    event.durationMs = number(durationMs);
    this.active.delete(key);
    this.recent.set(key, event.id);
    this.prune();
  }

  instant(
    key: string,
    node: number,
    label: string,
    history = false,
    parent?: string,
  ): void {
    this.start(key, node, label, parent);
    this.finish(key, "done", history ? null : 0);
  }

  toolStart(id: string, name: string, args: unknown, parent?: string): void {
    this.start(
      keyFor(id),
      classify(name, args, this.ctx?.cwd ?? "/", this.skills),
      clean(name, 40) || "Tool",
      parent ? keyFor(parent) : undefined,
    );
  }

  toolEnd(
    id: string,
    name: string,
    isError: boolean,
    duration?: number,
    parent?: string,
  ): void {
    const key = keyFor(id);
    if (!this.active.has(key) && !this.recent.has(key))
      this.toolStart(id, name, undefined, parent);
    this.finish(key, isError ? "error" : "done", number(duration));
    this.usageDirty = true;
  }

  provider(): void {
    this.finish("model", "unknown");
    this.recent.delete("model");
    this.start("model", 1, "Provider request");
  }

  messageStart(message: unknown): void {
    const m = object(message);
    if (m.role === "user")
      this.instant(`user:${++this.sequence}`, 0, "User-role message");
    if (m.role === "assistant" && !this.active.has("model")) {
      this.recent.delete("model");
      this.start("model", 1, "Assistant response");
    }
  }

  messageEnd(message: unknown): void {
    const m = object(message);
    if (m.role === "assistant") {
      const event = this.active.get("model");
      if (event) event.label = "Assistant response";
      this.finish(
        "model",
        m.stopReason === "aborted"
          ? "cancelled"
          : m.stopReason === "error"
            ? "error"
            : "done",
        number(m.durationMs),
      );
      this.failed = m.stopReason === "error";
    }
    this.usageDirty = true;
  }

  agentStart(): void {
    this.busy = true;
    this.failed = false;
  }

  settle(aborted: boolean): void {
    this.busy = false;
    for (const key of [...this.active.keys()])
      if (key !== "compaction" && key !== "wait")
        this.finish(key, aborted ? "cancelled" : "unknown");
    this.usageDirty = true;
  }

  wait(start: boolean): void {
    this.waiting = start;
    if (start) {
      this.recent.delete("wait");
      this.start("wait", 0, "Extension dialog wait");
    } else this.finish("wait", "done");
  }

  compact(
    start: boolean,
    outcome: "done" | "error" | "cancelled" = "done",
  ): void {
    this.compacting = start;
    if (start) {
      this.recent.delete("compaction");
      this.start("compaction", 6, "Context compaction");
    } else {
      if (!this.active.has("compaction"))
        this.start("compaction", 6, "Compaction completion observed");
      this.finish("compaction", outcome);
      this.usageDirty = true;
    }
  }

  skillInput(text: string, pi: ExtensionAPI): void {
    const command = text.trim().split(/\s/u, 1)[0];
    if (
      command?.startsWith("/skill:") &&
      pi
        .getCommands()
        .some((c) => c.source === "skill" && `/${c.name}` === command)
    )
      this.instant(`skill:${++this.sequence}`, 5, "Skill command observed");
  }

  userShell(): void {
    this.instant(
      `user-shell:${++this.sequence}`,
      3,
      "User shell command submitted",
      true,
    );
  }

  shutdown(): void {
    this.closed = true;
    for (const key of [...this.active.keys()]) this.finish(key, "unknown");
  }

  private replay(): void {
    if (!this.ctx) return;
    // Only the active branch. Old prompts/results/arguments stay in this process.
    const args = new Map<string, unknown>();
    for (const entry of this.ctx.sessionManager.getBranch()) {
      const e = object(entry);
      const m = object(e.message);
      if (e.type === "compaction")
        this.instant(`history:${entry.id}`, 6, "Compaction · history", true);
      if (m.role === "bashExecution") {
        const key = `history:${entry.id}`;
        this.start(key, 3, "User shell record · history");
        this.finish(
          key,
          m.cancelled === true
            ? "cancelled"
            : typeof m.exitCode === "number"
              ? m.exitCode === 0
                ? "done"
                : "error"
              : "unknown",
        );
      }
      if (m.role === "user")
        this.instant(
          `history:${entry.id}`,
          0,
          "User-role message · history",
          true,
        );
      if (m.role === "assistant") {
        const key = `history:${entry.id}`;
        this.start(key, 1, "Assistant response · history");
        this.finish(
          key,
          m.stopReason === "error"
            ? "error"
            : m.stopReason === "aborted"
              ? "cancelled"
              : "done",
          number(m.durationMs),
        );
        if (Array.isArray(m.content))
          for (const item of m.content) {
            const call = object(item);
            if (call.type === "toolCall" && typeof call.id === "string") {
              args.set(call.id, call.arguments);
              if (args.size > 512) args.delete(args.keys().next().value!);
            }
          }
      }
      if (
        m.role === "toolResult" &&
        typeof m.toolCallId === "string" &&
        typeof m.toolName === "string"
      ) {
        this.toolStart(m.toolCallId, m.toolName, args.get(m.toolCallId));
        this.finish(
          keyFor(m.toolCallId),
          m.isError === true ? "error" : "done",
          number(m.durationMs),
        );
        const last = this.events.at(-1);
        if (last) last.label += " · history";
        args.delete(m.toolCallId);
        const nested = object(m.nestedCalls).calls;
        if (Array.isArray(nested))
          for (const item of nested.slice(0, 256)) {
            const call = object(item);
            if (typeof call.name !== "string") continue;
            const key = `nested-history:${++this.sequence}`;
            this.start(
              key,
              classify(call.name, call.arguments, this.ctx.cwd, this.skills),
              `${clean(call.name, 40)} · history`,
              keyFor(m.toolCallId),
            );
            this.finish(
              key,
              call.status === "ok"
                ? "done"
                : call.status === "error"
                  ? "error"
                  : "unknown",
              number(call.durationMs),
            );
          }
      }
    }
  }

  private markHistory(): void {
    for (const event of this.events) {
      event.historical = true;
      event.start = 0;
      event.end = 0;
    }
  }

  private recordedUsage(): void {
    if (!this.ctx || !this.usageDirty) return;
    this.usageDirty = false;
    const sums = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    const known = new Set<string>();
    for (const entry of this.ctx.sessionManager.getBranch()) {
      const e = object(entry);
      const m = object(e.message);
      if (
        e.type !== "compaction" &&
        m.role !== "assistant" &&
        m.role !== "toolResult"
      )
        continue;
      const u = object(e.type === "compaction" ? e.usage : m.usage);
      for (const key of [
        "input",
        "output",
        "cacheRead",
        "cacheWrite",
        "cost",
      ] as const) {
        const value = number(key === "cost" ? object(u.cost).total : u[key]);
        if (value !== null) {
          sums[key] += value;
          known.add(key);
        }
      }
    }
    this.usage = Object.fromEntries(
      Object.entries(sums).map(([key, value]) => [
        key,
        known.has(key) ? value : null,
      ]),
    ) as LiveSnapshot["usage"];
  }

  snapshot(): LiveSnapshot {
    this.recordedUsage();
    const ctx = this.ctx;
    const context = ctx?.getContextUsage();
    return {
      id: clean(ctx?.sessionManager.getSessionId()),
      title: clean(ctx?.sessionManager.getSessionName() ?? "Pi session"),
      model: ctx?.model ? clean(`${ctx.model.provider}/${ctx.model.id}`) : null,
      thinking:
        (ctx ? clean(ctx.thinkingLevel) || null : null) ?? this.reasoning,
      contextTokens: number(context?.tokens),
      contextWindow: number(context?.contextWindow),
      contextPercent: number(context?.percent),
      usage: { ...this.usage },
      state: this.closed
        ? "CLOSED"
        : this.waiting
          ? "WAITING FOR YOU"
          : this.compacting
            ? "COMPACTING"
            : this.busy
              ? "WORKING"
              : this.failed
                ? "ERROR"
                : "IDLE",
      now: this.now(),
      counts: [...this.counts],
      events: this.events.map((e) => ({ ...e })),
    };
  }
}
