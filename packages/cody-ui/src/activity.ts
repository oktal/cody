import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { UIConfig } from "./config.ts";

interface Completion {
  seconds: number;
  outcome: "completed" | "error" | "aborted";
}

export class Activity {
  readonly active = new Set<string>();
  started: number | undefined;
  waiting = 0;
  outcome: "completed" | "error" | "aborted" = "completed";

  start(now: number): void {
    this.started ??= now;
    this.outcome = "completed";
  }

  settle(now: number, aborted: boolean): Completion | undefined {
    const started = this.started;
    this.started = undefined;
    this.active.clear();
    this.waiting = 0;
    return started === undefined
      ? undefined
      : {
          seconds: Math.max(0, (now - started) / 1000),
          outcome: aborted ? "aborted" : this.outcome,
        };
  }
}

export function registerAgentActivityIndicator(
  pi: ExtensionAPI,
  config: UIConfig["activity"],
): void {
  let activity = new Activity();
  let context: ExtensionContext | undefined;
  let timer: NodeJS.Timeout | undefined;
  let completionTimer: NodeJS.Timeout | undefined;
  let completion: Completion | undefined;
  let redraw: (() => void) | undefined;

  const clearCompletion = () => {
    clearTimeout(completionTimer);
    completionTimer = undefined;
    completion = undefined;
    redraw?.();
  };
  const update = () => {
    if (!context || activity.started === undefined) return;
    const phase = activity.waiting
      ? "Waiting for input"
      : activity.active.size
        ? `Working · ${activity.active.size} active operation${activity.active.size === 1 ? "" : "s"}`
        : "Working";
    const elapsed = config.showElapsed
      ? ` · ${Math.max(0, Math.floor((Date.now() - activity.started) / 1000))}s`
      : "";
    // This changes only Pi's working indicator. Retry, compaction and summary indicators retain priority.
    context.ui.setWorkingMessage(`${phase}${elapsed}`);
  };
  const reset = () => {
    clearInterval(timer);
    timer = undefined;
    clearCompletion();
    context?.ui.setWorkingMessage();
    activity = new Activity();
  };
  pi.on("session_start", (_event, ctx) => {
    reset();
    context = ctx.mode === "tui" ? ctx : undefined;
    if (!context) return;
    ctx.ui.setWidget("cody-ui-completion", (tui) => {
      redraw = () => tui.requestRender();
      return {
        invalidate() {},
        render(width) {
          if (!completion) return [];
          const label =
            completion.outcome === "aborted"
              ? "Interrupted"
              : completion.outcome === "error"
                ? "Failed"
                : "Worked";
          return [
            truncateToWidth(
              ctx.ui.theme.fg(
                completion.outcome === "completed" ? "muted" : "warning",
                `${label} for ${completion.seconds.toFixed(1)}s`,
              ),
              Math.max(0, width),
            ),
          ];
        },
        dispose() {
          redraw = undefined;
        },
      };
    });
  });
  pi.on("agent_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    clearCompletion();
    activity.start(Date.now());
    update();
    timer ??= setInterval(update, 1000);
    timer.unref();
  });
  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    activity.active.add(event.toolCallId);
    update();
  });
  pi.on("tool_execution_end", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    activity.active.delete(event.toolCallId);
    update();
  });
  pi.on("ui_prompt_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    activity.waiting++;
    update();
  });
  pi.on("ui_prompt_end", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    activity.waiting = Math.max(0, activity.waiting - 1);
    update();
  });
  pi.on("agent_before_settle", (event, ctx) => {
    if (ctx.mode === "tui") activity.outcome = event.outcome;
  });
  pi.on("agent_settled", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    clearInterval(timer);
    timer = undefined;
    const finished = activity.settle(Date.now(), event.aborted);
    ctx.ui.setWorkingMessage();
    if (config.completion === "duration" && finished) {
      completion = finished;
      redraw?.();
      completionTimer = setTimeout(clearCompletion, 5000);
      completionTimer.unref();
    }
  });
  pi.on("session_tree", () => reset());
  pi.on("session_compact", () => clearCompletion());
  pi.on("session_shutdown", () => {
    reset();
    context = undefined;
    redraw = undefined;
  });
}
