import type { Graph, GraphNode } from "./types.ts";

/** Returns every node of the graph, including those inside cases, in declaration order. */
export function graphNodes(graph: Pick<Graph, "nodes">): GraphNode[] {
  const all: GraphNode[] = [];
  const visit = (nodes: readonly GraphNode[]) => {
    for (const node of nodes) {
      all.push(node);
      if (node.kind === "match")
        for (const subgraph of Object.values(node.cases)) visit(subgraph.nodes);
    }
  };
  visit(graph.nodes);
  return all;
}
