import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
  type ExtensionUIContext,
  type Theme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { UIConfig } from "./config.ts";
import { Groups, groupedTools, type Result, type Status } from "./groups.ts";
import { RowLayout } from "./tool-rendering/layout.ts";
import {
  buildCallRow,
  buildResultRow,
  isShellTool,
  type RenderContext,
} from "./tool-rendering/rows.ts";

const factories = {
  read: createReadToolDefinition,
  grep: createGrepToolDefinition,
  find: createFindToolDefinition,
  ls: createLsToolDefinition,
  edit: createEditToolDefinition,
  write: createWriteToolDefinition,
};
interface RendererEnvironment {
  groups: Groups;
  config: UIConfig["tools"];
  getUI(): ExtensionUIContext | undefined;
}
interface RowState {
  repaintScheduled?: boolean;
  result?: Result;
}

function executionStatus(
  context: RenderContext,
  memberStatus?: Status,
): Status {
  if (context.isError) return "error";
  if (memberStatus) return memberStatus;
  if (!context.isPartial) return "success";
  return context.executionStarted ? "running" : "pending";
}

function createToolRenderers(
  name: string,
  { groups, config, getUI }: RendererEnvironment,
): ToolRenderers {
  const usesGroupPresentation =
    config.grouping === "consecutive" && !!groupedTools[name];
  function createRow(
    slot: "call" | "result",
    theme: Theme,
    context: RenderContext,
  ): Component {
    const state = context.state as RowState;
    let layout = new RowLayout();
    // Pi creates a new slot for context changes. The group index and active theme can change between paints.
    let lastResult:
      | {
          result: Result;
          toolStatus: Status;
          canHighlight: boolean;
          width: number;
        }
      | undefined;
    return {
      invalidate() {
        layout = new RowLayout();
        lastResult = undefined;
      },
      handleMouse(event) {
        const ui = getUI();
        const member = groups.members.get(context.toolCallId);
        if (
          event.type !== "click" ||
          event.button !== "left" ||
          !ui ||
          !usesGroupPresentation ||
          !member ||
          member.group.length < 2
        )
          return;
        ui.setToolsExpanded(!ui.getToolsExpanded());
        return { handled: true };
      },
      render(width) {
        if (width <= 0) return [];
        const member = groups.members.get(context.toolCallId);
        const toolStatus = executionStatus(context, member?.status);
        // One pending repaint per call (shared across both slots). Re-arm only
        // when rendered; stale rows cannot keep ticking after completion/reload.
        const animating = isShellTool(name) && toolStatus === "running";
        if (animating && member && !state.repaintScheduled && getUI()) {
          state.repaintScheduled = true;
          setTimeout(() => {
            state.repaintScheduled = false;
            if (
              getUI() &&
              groups.members.get(member.id) === member &&
              member.status === "running"
            )
              context.invalidate();
          }, 100).unref();
        }
        const row = {
          name,
          context,
          theme,
          toolStatus,
          usesGroupPresentation,
          width: Math.max(1, width - 2 * context.outputPad),
        };
        if (slot === "call") {
          layout.update(buildCallRow(row, member, !!state.result));
        } else {
          const result = state.result ?? member?.result;
          if (!result) return [];
          const canHighlight = theme === getUI()?.theme;
          if (
            animating ||
            lastResult?.result !== result ||
            lastResult.toolStatus !== toolStatus ||
            lastResult.canHighlight !== canHighlight ||
            lastResult.width !== width
          ) {
            layout.update(
              buildResultRow(
                row,
                result,
                config.diffPreviewLines,
                canHighlight,
              ),
            );
            lastResult = { result, toolStatus, canHighlight, width };
          }
        }
        return layout.render(width, context.outputPad, theme);
      },
    };
  }
  return {
    renderShell: "self",
    renderCall(_args, theme, context) {
      return createRow("call", theme, context);
    },
    renderResult(result, _options, theme, context) {
      (context.state as RowState).result = result;
      return createRow("result", theme, context);
    },
  };
}

export function installTools(
  pi: ExtensionAPI,
  config: UIConfig["tools"],
): Groups {
  let ui: ExtensionUIContext | undefined;
  pi.on("session_start", (_event, ctx) => {
    ui = ctx.mode === "tui" ? ctx.ui : undefined;
  });
  pi.on("session_shutdown", () => {
    ui = undefined;
  });
  const excluded = new Set<string>();
  const ownsBuiltin = (name: string) =>
    !excluded.has(name) &&
    pi
      .getAllTools()
      .some(
        (tool) => tool.name === name && tool.sourceInfo.source === "builtin",
      );
  const groups = new Groups(ownsBuiltin, config.grouping === "consecutive");
  const environment = { groups, config, getUI: () => ui };
  const builtins = Object.fromEntries(
    Object.entries(factories).map(([name, create]) => [name, create(".")]),
  );
  pi.registerToolRenderer((name, next) => {
    const original = next();
    if (
      (!groupedTools[name] && name !== "edit" && name !== "write") ||
      !ownsBuiltin(name)
    )
      return original;
    const builtin = builtins[name];
    if (
      builtin &&
      original &&
      (original.renderCall !== builtin.renderCall ||
        original.renderResult !== builtin.renderResult)
    ) {
      excluded.add(name);
      groups.exclude(name);
      return original;
    }
    return createToolRenderers(name, environment);
  });
  return groups;
}
