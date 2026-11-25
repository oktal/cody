import { accessSync, constants } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { MapDock } from "./dock.ts";
import { SessionCollector } from "./collector.ts";

// Event collection is public API only. The opt-in dock still uses Pi's private
// root getter as documented; neither prompts nor tool results are transmitted.
export default function activityMap(pi: ExtensionAPI): void {
  let dock: MapDock | undefined;
  const collector = new SessionCollector();
  const binary = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../target/release/cody-activitymap",
  );
  const dispose = () => {
    dock?.dispose();
    dock = undefined;
  };
  const observe = (ctx: ExtensionContext, fn: () => void) => {
    if (ctx.mode !== "tui") return;
    collector.touch(ctx);
    fn();
  };
  const open = (ctx: ExtensionContext): boolean => {
    if (dock?.active) return true;
    if (ctx.mode !== "tui") {
      ctx.ui.notify("Activity map requires interactive Pi", "warning");
      return false;
    }
    let tui: TUI | undefined;
    const key = "cody-activitymap-prototype-access";
    try {
      accessSync(binary, constants.X_OK);
      ctx.ui.setWidget(key, (host) => {
        tui = host;
        return { render: () => [], invalidate() {} };
      });
      if (!tui) throw new Error("Pi did not provide an interactive TUI");
      collector.touch(ctx);
      dock = new MapDock(tui, ctx.ui.theme, binary, () => collector.snapshot());
      return true;
    } catch (e) {
      ctx.ui.notify(
        `Activity map: ${e instanceof Error ? e.message : String(e)}. Build packages/cody-activitymap with cargo build --release.`,
        "error",
      );
      return false;
    } finally {
      ctx.ui.setWidget(key, undefined);
    }
  };
  pi.registerFlag("activity-map", {
    type: "boolean",
    default: false,
    description: "Open live session activity map sidebar",
  });
  pi.registerCommand("activity-map", {
    description: "Session activity sidebar: live | on | off | focus",
    handler: async (args, ctx) => {
      const action = args.trim();
      if (action === "off" || (!action && dock?.active)) {
        dispose();
        return;
      }
      if (action === "live" || action === "on") {
        dispose();
        open(ctx);
        return;
      }
      if (action && action !== "on" && action !== "focus") {
        ctx.ui.notify("Usage: /activity-map [live|on|off|focus]", "warning");
        return;
      }
      if (open(ctx) && action === "focus") dock?.toggleFocus();
    },
  });
  pi.registerShortcut("ctrl+alt+m", {
    description: "Move focus between Pi and the activity map",
    handler: async (ctx) => {
      if (open(ctx)) dock?.toggleFocus();
    },
  });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    collector.setSkills(pi);
    collector.reset(ctx);
    if (pi.getFlag("activity-map")) open(ctx);
  });
  pi.on("session_tree", (_event, ctx) =>
    observe(ctx, () => {
      collector.setSkills(pi);
      collector.reset(ctx);
    }),
  );
  pi.on("session_shutdown", () => {
    collector.shutdown();
    dispose();
  });
  pi.on("agent_start", (_event, ctx) =>
    observe(ctx, () => collector.agentStart()),
  );
  pi.on("agent_settled", (event, ctx) =>
    observe(ctx, () => collector.settle(event.aborted)),
  );
  pi.on("before_provider_request", (_event, ctx) =>
    observe(ctx, () => {
      if (!ctx.isIdle()) collector.provider();
    }),
  );
  pi.on("message_start", (event, ctx) =>
    observe(ctx, () => collector.messageStart(event.message)),
  );
  pi.on("message_end", (event, ctx) =>
    observe(ctx, () => collector.messageEnd(event.message)),
  );
  pi.on("tool_execution_start", (event, ctx) =>
    observe(ctx, () => {
      if (event.toolName === "read") collector.setSkills(pi);
      collector.toolStart(
        event.toolCallId,
        event.toolName,
        event.args,
        event.parentToolCallId,
      );
    }),
  );
  pi.on("tool_execution_end", (event, ctx) =>
    observe(ctx, () =>
      collector.toolEnd(
        event.toolCallId,
        event.toolName,
        event.isError,
        event.durationMs,
        event.parentToolCallId,
      ),
    ),
  );
  pi.on("ui_prompt_start", (_event, ctx) =>
    observe(ctx, () => collector.wait(true)),
  );
  pi.on("ui_prompt_end", (_event, ctx) =>
    observe(ctx, () => collector.wait(false)),
  );
  pi.on("session_before_compact", (_event, ctx) =>
    observe(ctx, () => collector.compact(true)),
  );
  pi.on("session_compact", (_event, ctx) =>
    observe(ctx, () => collector.compact(false)),
  );
  pi.on("session_compact_failed", (event, ctx) =>
    observe(ctx, () =>
      collector.compact(false, event.aborted ? "cancelled" : "error"),
    ),
  );
  pi.on("input", (event, ctx) =>
    observe(ctx, () => collector.skillInput(event.text, pi)),
  );
  pi.on("user_bash", (_event, ctx) =>
    observe(ctx, () => collector.userShell()),
  );
  pi.on("model_select", (_event, ctx) =>
    observe(ctx, () => collector.setSkills(pi)),
  );
  pi.on("thinking_level_select", (_event, ctx) =>
    observe(ctx, () => collector.setSkills(pi)),
  );
  pi.on("session_info_changed", (_event, ctx) => observe(ctx, () => {}));
}
