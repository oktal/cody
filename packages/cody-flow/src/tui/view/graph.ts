import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Graph } from "cody-flow";
import type { Direction } from "#tui/view/navigation";
import {
  layoutGraph,
  type GraphLayout,
  type Point,
  type Route,
} from "#tui/view/graph-layout";

// Four connection bits (up, right, down, left) compose corners, splits and joins.
const glyphs = " │─└││┌├─┘─┴┐┤┬┼";

/** Paints the visible part of an orthogonal edge into viewport-relative cells. */
function drawRoute(
  grid: number[][],
  route: Route,
  [left, top]: Point,
  width: number,
): void {
  const height = grid.length;
  for (let i = 1; i < route.points.length; i++) {
    const [x, y] = route.points[i - 1]!;
    const [ex, ey] = route.points[i]!;
    const dx = Math.sign(ex - x),
      dy = Math.sign(ey - y);
    const length = Math.abs(ex - x) + Math.abs(ey - y);
    if (!length) continue;
    const forward = dx > 0 ? 2 : dx < 0 ? 8 : dy > 0 ? 4 : 1;
    const back = ((forward << 2) | (forward >> 2)) & 15;
    const first = Math.max(
      0,
      dx > 0
        ? left - x
        : dx < 0
          ? x - left - width + 1
          : dy > 0
            ? top - y
            : y - top - height + 1,
    );
    const last = Math.min(
      length,
      dx > 0
        ? left + width - 1 - x
        : dx < 0
          ? x - left
          : dy > 0
            ? top + height - 1 - y
            : y - top,
    );
    for (let step = first; step <= last; step++) {
      const row = grid[y + dy * step - top],
        col = x + dx * step - left;
      if (row && col >= 0 && col < width)
        row[col] =
          row[col]! | (step ? back : 0) | (step < length ? forward : 0);
    }
  }
  const [x, y] = route.points.at(-1)!;
  if (grid[y - top] && x >= left && x < left + width)
    grid[y - top]![x - left] = 16;
}

/** Centers a fitting graph on one axis; otherwise follows selection within the graph bounds. */
function viewportOrigin(
  extent: number,
  viewport: number,
  focus: number,
  boxSize: number,
): number {
  if (extent <= viewport) return -Math.floor((viewport - extent) / 2);
  const centered = focus - Math.floor((viewport - boxSize) / 2);
  return Math.max(0, Math.min(centered, extent - viewport));
}

/** A pannable, read-only view over the invocation boxes and directed dependencies. */
export class GraphView {
  private readonly graph: Graph;
  private selected = 0;
  private cached?: { width: number; layout: GraphLayout };

  constructor(graph: Graph) {
    this.graph = graph;
  }

  /** Moves along direct dependencies vertically or between adjacent boxes on one row. */
  move(direction: Direction): void {
    const boxes = this.cached?.layout.boxes;
    const current = boxes?.[this.selected];
    if (!boxes || !current) return;
    const [x, y] = current.origin;
    const horizontal = direction === "left" || direction === "right";
    const candidates = boxes.filter((box) => {
      const [cx, cy] = box.origin;
      if (horizontal)
        return cy === y && (direction === "left" ? cx < x : cx > x);
      if (direction === "up")
        return current.node.dependencies.includes(box.node.id);
      return box.node.dependencies.includes(current.node.id);
    });
    // Prefer the nearest connected rank, then the closest column. Build order breaks ties.
    candidates.sort(
      (a, b) =>
        Math.abs(a.origin[1] - y) - Math.abs(b.origin[1] - y) ||
        Math.abs(a.origin[0] - x) - Math.abs(b.origin[0] - x),
    );
    if (candidates[0]) this.selected = boxes.indexOf(candidates[0]);
  }

  render(width: number, height: number, theme: Theme): string[] {
    if (this.cached?.width !== width)
      this.cached = { width, layout: layoutGraph(this.graph, width) };
    const { boxWidth, boxes, routes } = this.cached.layout;
    const focus = boxes[this.selected];
    if (!focus) return [truncateToWidth("No task invocations", width)];
    const [fx, fy] = focus.origin;
    const left = viewportOrigin(this.cached.layout.width, width, fx, boxWidth);
    const top = viewportOrigin(this.cached.layout.height, height, fy, 3);
    const grid = Array.from({ length: height }, () =>
      Array<number>(width).fill(0),
    );
    for (const route of routes) drawRoute(grid, route, [left, top], width);
    const lines = grid.map((row) =>
      theme.fg(
        "borderMuted",
        row.map((mask) => (mask === 16 ? "▼" : glyphs[mask])).join(""),
      ),
    );
    for (const box of boxes) {
      const [x, y] = box.origin;
      if (
        x + boxWidth <= left ||
        x >= left + width ||
        y + 3 <= top ||
        y >= top + height
      )
        continue;
      const label = truncateToWidth(
        `${box === focus ? "›" : " "}${replaceControlCharacters(box.node.name)}`,
        boxWidth - 2,
      );
      const rule = "─".repeat(boxWidth - 2);
      const rows = [
        `╭${rule}╮`,
        `│${label}${" ".repeat(boxWidth - 2 - visibleWidth(label))}│`,
        `╰${rule}╯`,
      ];
      rows.forEach((text, i) => {
        const row = y + i - top;
        if (row < 0 || row >= height) return;
        const start = Math.max(0, x - left),
          end = Math.min(width, x - left + boxWidth);
        const cells = sliceByColumn(
          text,
          Math.max(0, left - x),
          end - start,
          true,
        );
        lines[row] =
          sliceByColumn(lines[row]!, 0, start, true) +
          theme.fg(
            box === focus ? "accent" : "text",
            cells.padEnd(cells.length + end - start - visibleWidth(cells)),
          ) +
          sliceByColumn(lines[row]!, end, width - end, true);
      });
    }
    return lines;
  }
}
