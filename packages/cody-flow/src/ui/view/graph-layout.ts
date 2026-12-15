import { replaceControlCharacters, visibleWidth } from "@earendil-works/pi-tui";
import { graphNodes } from "#graph/traversal";
import type { Graph, GraphNode } from "#graph/types";

/** A terminal-cell coordinate in the unclipped graph. */
export type Point = readonly [column: number, row: number];

/** A three-line box in the graph for a task call or a match. */
export interface NodeBox {
  /** The call or match represented by this box. */
  node: GraphNode;
  /** The text shown in the box: a task's name, or a match with its cases such as `triage ▸ match {fix | report}`. */
  label: string;
  /** IDs of the boxes this one is drawn below: the node's dependencies, plus the match whose case contains it. */
  parents: readonly string[];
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

/** Describes a node in the box that represents it, naming the case that holds it and, for a match, its key and cases. */
function describe(
  node: GraphNode,
  inCase: { matchId: string; name: string } | undefined,
  byId: ReadonlyMap<string, GraphNode>,
): string {
  const enclosing = inCase && byId.get(inCase.matchId);
  const isWhen = enclosing?.kind === "match" && enclosing.display === "when";
  const caseLabel = !inCase
    ? undefined
    : isWhen && inCase.name === "true"
      ? "then"
      : isWhen && inCase.name === "false"
        ? "else"
        : inCase.name;
  const prefix = caseLabel === undefined ? "" : `${caseLabel}: `;
  if (node.kind === "task") return `${prefix}${node.name}`;
  const key =
    node.key.kind === "reference" ? byId.get(node.key.nodeId) : undefined;
  const source = key?.kind === "task" ? `${key.name} ▸ ` : "";
  const cases =
    node.display === "when" ? ["then", "else"] : Object.keys(node.cases);
  return `${prefix}${source}${node.display} {${cases.join(" | ")}}`;
}

/** Places each box one level below its deepest prerequisite; a match's cases go below the match, and its consumers below its cases. */
export function layoutGraph(graph: Graph, width: number): GraphLayout {
  const nodes = graphNodes(graph);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const caseOf = new Map<string, { matchId: string; name: string }>();
  const members = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.kind !== "match") continue;
    for (const [name, subgraph] of Object.entries(node.cases)) {
      for (const inner of graphNodes(subgraph))
        members.set(node.id, [...(members.get(node.id) ?? []), inner.id]);
      for (const inner of subgraph.nodes)
        caseOf.set(inner.id, { matchId: node.id, name });
    }
  }
  const labels = new Map(
    nodes.map((node) => [node.id, describe(node, caseOf.get(node.id), byId)]),
  );
  const parentsOf = (node: GraphNode) => [
    ...node.dependencies,
    ...(caseOf.has(node.id) ? [caseOf.get(node.id)!.matchId] : []),
  ];
  // Two borders and the selection marker occupy three cells beyond the label.
  const labelWidth = [...labels.values()].reduce(
    (max, label) =>
      Math.max(max, visibleWidth(replaceControlCharacters(label))),
    0,
  );
  const boxWidth = Math.max(5, Math.min(labelWidth + 3, width));
  const levels = new Map<string, number>();
  const counts: number[] = [];
  for (const node of nodes) {
    // Build order is topological: arguments only reference earlier nodes.
    // A consumer of a match also waits for every node inside it, so the match's cases are drawn above it.
    const above = [
      ...parentsOf(node),
      ...node.dependencies.flatMap((id) => members.get(id) ?? []),
    ];
    const level = above.reduce(
      (max, id) => Math.max(max, levels.get(id)! + 1),
      0,
    );
    levels.set(node.id, level);
    counts[level] = (counts[level] ?? 0) + 1;
  }
  const columns = counts.reduce((max, n) => Math.max(max, n), 0);
  const stride = boxWidth + 3;
  const next = new Map<number, number>();
  const boxes = nodes.map((node): NodeBox => {
    const level = levels.get(node.id)!;
    const slot = next.get(level) ?? 0;
    next.set(level, slot + 1);
    const indent = Math.floor(((columns - counts[level]!) * stride) / 2);
    return {
      node,
      label: labels.get(node.id)!,
      parents: parentsOf(node),
      origin: [indent + slot * stride, level * 8],
    };
  });
  const boxById = new Map(boxes.map((box) => [box.node.id, box]));
  const routes: Route[] = [];
  let bypass = columns * stride;
  for (const target of boxes) {
    for (const id of target.parents) {
      const [x, y] = boxById.get(id)!.origin;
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
