import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type SessionModel = Readonly<{
  id: string;
  display_name: string;
  provider: string;
}>;

export type SessionWorkspace = Readonly<{
  current_dir: string;
  /** The session's original working directory, not a detected repository root. */
  project_dir: string;
  /** "detached" for detached HEAD; null outside Git. */
  git_branch: string | null;
}>;

export type SessionCost = Readonly<{
  /** Recorded estimated USD cost across all session branches. */
  total_cost_usd: number;
}>;

export type SessionUsage = Readonly<{
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}>;

export type SessionContextWindow = Readonly<{
  /** Cumulative recorded input, including cache reads and writes, across all branches. */
  total_input_tokens: number;
  total_output_tokens: number;
  context_window_size: number | null;
  /** Current estimated occupancy; null when unknown, including after compaction. */
  used_percentage: number | null;
  remaining_percentage: number | null;
  /** Latest assistant response on the active branch; not a context occupancy estimate. */
  current_usage: SessionUsage | null;
}>;

export type SessionThinking = Readonly<{ enabled: boolean }>;
export type SessionEffort = Readonly<{ level: ThinkingLevel }>;

export type SessionData = Readonly<{
  cwd: string;
  session_id: string;
  session_name?: string;
  transcript_path?: string;
  model?: SessionModel;
  workspace: SessionWorkspace;
  cost: SessionCost;
  context_window: SessionContextWindow;
  thinking: SessionThinking;
  effort: SessionEffort;
}>;

/** Public Pi data access needed to build a snapshot; no UI or mutation APIs. */
export type SessionDataSource = Pick<
  ExtensionContext,
  "cwd" | "sessionManager" | "model" | "getContextUsage"
>;

/** Collect a snapshot after session changes, not on every terminal repaint. */
export function collectSessionData(
  ctx: SessionDataSource,
  thinkingLevel: ThinkingLevel,
  gitBranch: string | null,
): SessionData {
  const manager = ctx.sessionManager;
  let input = 0;
  let output = 0;
  let cost = 0;
  for (const entry of manager.getEntries()) {
    let usage: Usage | undefined;
    if (
      entry.type === "usage" ||
      entry.type === "compaction" ||
      entry.type === "branch_summary"
    ) {
      usage = entry.usage;
    } else if (
      entry.type === "message" &&
      (entry.message.role === "assistant" ||
        entry.message.role === "toolResult")
    ) {
      usage = entry.message.usage;
    }
    if (usage) {
      input += usage.input + usage.cacheRead + usage.cacheWrite;
      output += usage.output;
      cost += usage.cost.total;
    }
  }

  let currentUsage: SessionUsage | null = null;
  const branch = manager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === "message" && entry.message.role === "assistant") {
      const usage = entry.message.usage;
      currentUsage = {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_creation_input_tokens: usage.cacheWrite,
        cache_read_input_tokens: usage.cacheRead,
      };
      break;
    }
  }

  const context = ctx.getContextUsage();
  const percent = context?.percent ?? null;
  const name = manager.getSessionName();
  const file = manager.getSessionFile();
  const model = ctx.model;
  return {
    cwd: ctx.cwd,
    session_id: manager.getSessionId(),
    ...(name === undefined ? {} : { session_name: name }),
    ...(file === undefined ? {} : { transcript_path: file }),
    ...(model === undefined
      ? {}
      : {
          model: {
            id: model.id,
            display_name: model.name,
            provider: model.provider,
          },
        }),
    workspace: {
      current_dir: ctx.cwd,
      project_dir: manager.getCwd(),
      git_branch: gitBranch,
    },
    cost: { total_cost_usd: cost },
    context_window: {
      total_input_tokens: input,
      total_output_tokens: output,
      context_window_size:
        context?.contextWindow ?? model?.contextWindow ?? null,
      used_percentage: percent,
      remaining_percentage: percent === null ? null : 100 - percent,
      current_usage: currentUsage,
    },
    thinking: { enabled: thinkingLevel !== "off" },
    effort: { level: thinkingLevel },
  };
}
