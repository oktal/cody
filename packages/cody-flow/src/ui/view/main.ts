import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  matchesKey,
  replaceControlCharacters,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import type { LogicalPlan } from "#graph/types";
import type { Value } from "#dsl/types";
import { CodeView } from "./code.ts";
import { GraphView } from "./graph.ts";
import { directionForKey } from "./navigation.ts";

/** The user's decision about running the displayed plan. */
type ReviewDecision = "approve" | "dismiss";

/** A workflow review with persistent Code and Graph tabs. */
export class MainView implements Component {
  private tab: "code" | "graph";
  /** The navigation keys shown for each tab. */
  private readonly hints: { readonly code: string; readonly graph: string };
  private readonly code: CodeView;
  private readonly graph: GraphView;
  private readonly name: string;
  private readonly theme: Theme;
  private readonly rows: () => number;
  private readonly redraw: () => void;
  private readonly finish: (decision: ReviewDecision) => void;

  constructor(
    plan: LogicalPlan<Value>,
    theme: Theme,
    rows: () => number,
    redraw: () => void,
    finish: (decision: ReviewDecision) => void,
  ) {
    const patched = plan.module.original !== undefined;
    // Patched workflows open on their changes, which the graph may not reveal.
    this.tab = patched ? "code" : "graph";
    this.hints = {
      code: patched
        ? "hjkl/←↓↑→ scroll · n/p next/previous patch"
        : "hjkl/←↓↑→ scroll",
      graph: "hjkl/←↓↑→ select",
    };
    this.code = new CodeView(plan.module, theme);
    this.graph = new GraphView(plan.graph);
    this.name = replaceControlCharacters(plan.name);
    this.theme = theme;
    this.rows = rows;
    this.redraw = redraw;
    this.finish = finish;
  }

  invalidate(): void {
    this.code.invalidate();
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) return this.finish("dismiss");
    if (matchesKey(data, "a")) return this.finish("approve");
    if (matchesKey(data, "tab") || matchesKey(data, "shift+tab"))
      this.tab = this.tab === "code" ? "graph" : "code";
    else if (this.tab === "code" && matchesKey(data, "n")) this.code.jump(1);
    else if (this.tab === "code" && matchesKey(data, "p")) this.code.jump(-1);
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
    const rule = "─".repeat(inner);
    return [
      border(`╭${rule}╮`),
      row(header),
      ...body.map(row),
      row(
        this.theme.fg(
          "muted",
          `a Approve & run · Esc dismiss · Tab switch · ${this.hints[this.tab]}`,
        ),
      ),
      border(`╰${rule}╯`),
    ];
  }
}

/** Displays the plan and returns the user's execution decision. */
export async function openWorkflowView(
  ctx: ExtensionContext,
  plan: LogicalPlan<Value>,
): Promise<ReviewDecision> {
  if (ctx.mode !== "tui")
    throw new Error("Workflow review requires interactive Pi");
  return ctx.ui.custom<ReviewDecision>(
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
