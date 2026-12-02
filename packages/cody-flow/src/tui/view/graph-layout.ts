import { replaceControlCharacters, visibleWidth } from "@earendil-works/pi-tui";
import type { Graph, TaskNode } from "cody-flow";

/** A terminal-cell coordinate in the unclipped graph. */
export type Point = readonly [column: number, row: number];

/** A three-line invocation box in the graph. */
export interface NodeBox {
  /** The call represented by this box. */
  node: TaskNode;
  /** Upper left cell. */
  origin: Point;
}

/** A directed dependency, expressed as orthogonal waypoints ending at its arrowhead. */
export interface Route {
  /** Producing invocation ID. */
  from: string;
  /** Consuming invocation ID. */
  to: string;
  /** Path from the bottom of the producer to just above the consumer. */
  points: readonly Point[];
}

/** Stable geometry shared by all selections in a given viewport width. */
export interface GraphLayout {
  /** Occupied columns, including outside routing lanes. */
  width: number;
  /** Occupied rows, including the final row of boxes. */
  height: number;
  /** Box width in terminal columns, including borders. */
  boxWidth: number;
  /** Invocation boxes in declaration order. */
  boxes: NodeBox[];
  /** One path per declared dependency. */
  routes: Route[];
}

/** Places each invocation one level below its deepest prerequisite. */
export function layoutGraph(graph: Graph, width: number): GraphLayout {
  // Two borders and the selection marker occupy three cells beyond the label.
  const labelWidth = graph.nodes.reduce(
    (max, node) =>
      Math.max(max, visibleWidth(replaceControlCharacters(node.name))),
    0,
  );
  const boxWidth = Math.max(5, Math.min(labelWidth + 3, width));
  const levels = new Map<string, number>();
  const counts: number[] = [];
  for (const node of graph.nodes) {
    // Build order is topological: arguments only reference earlier invocations.
    const level = node.dependencies.reduce(
      (max, id) => Math.max(max, levels.get(id)! + 1),
      0,
    );
    levels.set(node.id, level);
    counts[level] = (counts[level] ?? 0) + 1;
  }
  const columns = counts.reduce((max, n) => Math.max(max, n), 0);
  const stride = boxWidth + 3;
  const next = new Map<number, number>();
  const boxes = graph.nodes.map((node): NodeBox => {
    const level = levels.get(node.id)!;
    const slot = next.get(level) ?? 0;
    next.set(level, slot + 1);
    const indent = Math.floor(((columns - counts[level]!) * stride) / 2);
    return { node, origin: [indent + slot * stride, level * 8] };
  });
  const byId = new Map(boxes.map((box) => [box.node.id, box]));
  const routes: Route[] = [];
  let bypass = columns * stride;
  for (const target of boxes) {
    for (const id of target.node.dependencies) {
      const [x, y] = byId.get(id)!.origin;
      const [tx, ty] = target.origin;
      const a = x + Math.floor(boxWidth / 2),
        b = tx + Math.floor(boxWidth / 2);
      // Long edges use an outside lane so they cannot cut through intermediate boxes.
      const bends: Point[] =
        ty - y === 8
          ? [
              [a, y + 5],
              [b, y + 5],
            ]
          : [
              [a, y + 4],
              [bypass, y + 4],
              [bypass, ty - 3],
              [b, ty - 3],
            ];
      if (ty - y > 8) bypass += 2;
      routes.push({
        from: id,
        to: target.node.id,
        points: [[a, y + 3], ...bends, [b, ty - 1]],
      });
    }
  }
  const boxExtent = boxes.reduce(
    (max, box) => Math.max(max, box.origin[0] + boxWidth),
    0,
  );
  const routeExtent = routes.reduce(
    (max, route) =>
      route.points.reduce((extent, [x]) => Math.max(extent, x + 1), max),
    boxExtent,
  );
  return {
    width: routeExtent,
    height: counts.length ? (counts.length - 1) * 8 + 3 : 0,
    boxWidth,
    boxes,
    routes,
  };
}
