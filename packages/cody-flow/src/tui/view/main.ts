import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  matchesKey,
  replaceControlCharacters,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import type { LogicalPlan, Value } from "cody-flow";
import { CodeView } from "#tui/view/code";
import { GraphView } from "#tui/view/graph";
import { directionForKey } from "#tui/view/navigation";

/** A read-only workflow review with persistent Code and Graph tabs. */
export class MainView implements Component {
  private tab: "code" | "graph" = "graph";
  private readonly code: CodeView;
  private readonly graph: GraphView;
  private readonly name: string;
  private readonly theme: Theme;
  private readonly rows: () => number;
  private readonly redraw: () => void;
  private readonly close: () => void;

  constructor(
    plan: LogicalPlan<Value>,
    theme: Theme,
    rows: () => number,
    redraw: () => void,
    close: () => void,
  ) {
    this.code = new CodeView(plan.module.source);
    this.graph = new GraphView(plan.graph);
    this.name = replaceControlCharacters(plan.name);
    this.theme = theme;
    this.rows = rows;
    this.redraw = redraw;
    this.close = close;
  }

  invalidate(): void {
    this.code.invalidate();
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) return this.close();
    if (matchesKey(data, "tab") || matchesKey(data, "shift+tab"))
      this.tab = this.tab === "code" ? "graph" : "code";
    else {
      const direction = directionForKey(data);
      if (!direction) return;
      this[this.tab].move(direction);
    }
    this.redraw();
  }

  /** Insets the source without scrolling its margins or hiding it on small screens. */
  private renderCode(width: number, height: number): string[] {
    const inset = Math.min(2, Math.floor((width - 1) / 2));
    const gap = height >= 3 ? [""] : [];
    const lines = this.code.render(width - 2 * inset, height - 2 * gap.length);
    return [...gap, ...lines.map((line) => " ".repeat(inset) + line), ...gap];
  }

  render(width: number): string[] {
    if (width < 3) return [];
    const inner = width - 2;
    const height = Math.max(1, Math.min(24, Math.floor(this.rows() * 0.8) - 4));
    const border = (text: string) => this.theme.fg("border", text);
    const row = (content: string) => {
      const line = truncateToWidth(content, inner);
      return (
        border("│") +
        line +
        " ".repeat(inner - visibleWidth(line)) +
        border("│")
      );
    };
    const tab = (name: string, active: boolean) =>
      active
        ? this.theme.fg("accent", `[ ${name} ]`)
        : this.theme.fg("muted", name);
    const header = `${tab("Code", this.tab === "code")}   ${tab("Graph", this.tab === "graph")}   ${this.name}`;
    const body =
      this.tab === "code"
        ? this.renderCode(inner, height)
        : this.graph.render(inner, height, this.theme);
    const hint = this.tab === "code" ? "hjkl/←↓↑→ scroll" : "hjkl/←↓↑→ select";
    const rule = "─".repeat(inner);
    return [
      border(`╭${rule}╮`),
      row(header),
      ...body.map(row),
      row(this.theme.fg("muted", `Tab switch · ${hint} · Esc close`)),
      border(`╰${rule}╯`),
    ];
  }
}

/** Opens an already-built logical plan without preparing it or registering any execution action. */
export async function openWorkflowView(
  ctx: ExtensionContext,
  plan: LogicalPlan<Value>,
): Promise<void> {
  if (ctx.mode !== "tui")
    throw new Error("Workflow review requires interactive Pi");
  await ctx.ui.custom<void>(
    (tui, theme, _keys, done) =>
      new MainView(
        plan,
        theme,
        () => tui.terminal.rows,
        () => tui.requestRender(),
        done,
      ),
    {
      overlay: true,
      overlayOptions: {
        anchor: "center",
        width: 96,
        maxHeight: "80%",
        margin: 1,
      },
    },
  );
}
