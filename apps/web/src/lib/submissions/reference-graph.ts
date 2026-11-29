export const CARD_WIDTH = 224;
export const CARD_HEIGHT = 100;
const COLUMN_GAP = 16;
const ROW_GAP = 56;
const LABEL_WIDTH = 64;
const PADDING = 16;

interface GraphNode {
  id: number;
}

interface GraphEdge {
  source: number;
  target: number;
}

export interface PlacedNode<T extends GraphNode> {
  node: T;
  generation: number;
  x: number;
  y: number;
}

export interface PlacedEdge extends GraphEdge {
  path: string;
}

export interface ReferenceGraphLayout<T extends GraphNode> {
  width: number;
  height: number;
  generations: { index: number; y: number }[];
  nodes: PlacedNode<T>[];
  edges: PlacedEdge[];
}

function groupBy<K, V>(entries: [K, V][]): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const [key, value] of entries) {
    groups.set(key, [...(groups.get(key) ?? []), value]);
  }
  return groups;
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function layoutReferenceGraph<T extends GraphNode>(
  nodes: T[],
  edges: GraphEdge[],
): ReferenceGraphLayout<T> {
  const targetsOf = groupBy(edges.map((edge) => [edge.source, edge.target]));
  const generationOf = new Map<number, number>();
  for (const node of [...nodes].sort((a, b) => a.id - b.id)) {
    const parents = (targetsOf.get(node.id) ?? []).flatMap(
      (target) => generationOf.get(target) ?? [],
    );
    generationOf.set(
      node.id,
      parents.length === 0 ? 0 : Math.max(...parents) + 1,
    );
  }

  const generationCount = Math.max(0, ...generationOf.values()) + 1;
  const rows = Array.from({ length: generationCount }, (_, index) =>
    nodes.filter((node) => generationOf.get(node.id) === index),
  );
  const widestRow = Math.max(...rows.map((row) => row.length));
  const step = CARD_WIDTH + COLUMN_GAP;
  const centerX = new Map<number, number>();
  const placed: PlacedNode<T>[] = [];

  rows.forEach((row, generation) => {
    const barycenter = (node: T) => {
      const parentCenters = (targetsOf.get(node.id) ?? []).flatMap(
        (target) => centerX.get(target) ?? [],
      );
      return parentCenters.length === 0 ? 0 : average(parentCenters);
    };
    const ordered = [...row].sort(
      (a, b) => barycenter(a) - barycenter(b) || a.id - b.id,
    );
    const rowOffset = ((widestRow - ordered.length) * step) / 2;
    ordered.forEach((node, index) => {
      const x = PADDING + LABEL_WIDTH + rowOffset + index * step;
      const y = PADDING + generation * (CARD_HEIGHT + ROW_GAP);
      centerX.set(node.id, x + CARD_WIDTH / 2);
      placed.push({ node, generation, x, y });
    });
  });

  const position = new Map(placed.map((entry) => [entry.node.id, entry]));
  const byX = (a: number, b: number) =>
    (position.get(a)?.x ?? 0) - (position.get(b)?.x ?? 0);
  const outgoing = groupBy(edges.map((edge) => [edge.target, edge.source]));
  const incoming = groupBy(edges.map((edge) => [edge.source, edge.target]));
  for (const list of [...outgoing.values(), ...incoming.values()]) {
    list.sort(byX);
  }

  const placedEdges = edges.flatMap((edge): PlacedEdge[] => {
    const from = position.get(edge.target);
    const to = position.get(edge.source);
    const outList = outgoing.get(edge.target) ?? [];
    const inList = incoming.get(edge.source) ?? [];
    if (!from || !to) {
      return [];
    }
    const x1 =
      from.x +
      (CARD_WIDTH * (outList.indexOf(edge.source) + 1)) / (outList.length + 1);
    const y1 = from.y + CARD_HEIGHT;
    const x2 =
      to.x +
      (CARD_WIDTH * (inList.indexOf(edge.target) + 1)) / (inList.length + 1);
    const y2 = to.y - 2;
    const bend = Math.max(18, (y2 - y1) / 2);
    return [
      {
        ...edge,
        path: `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`,
      },
    ];
  });

  return {
    width: PADDING * 2 + LABEL_WIDTH + widestRow * step - COLUMN_GAP,
    height:
      PADDING * 2 + generationCount * (CARD_HEIGHT + ROW_GAP) - ROW_GAP,
    generations: rows.map((_, index) => ({
      index,
      y: PADDING + index * (CARD_HEIGHT + ROW_GAP),
    })),
    nodes: placed,
    edges: placedEdges,
  };
}

export function reachableFrom(
  edges: GraphEdge[],
  start: number,
  direction: "references" | "citations",
): Set<number> {
  const next = groupBy(
    edges.map((edge) =>
      direction === "references"
        ? [edge.source, edge.target]
        : [edge.target, edge.source],
    ),
  );
  const visited = new Set<number>();
  const queue = [start];
  for (const current of queue) {
    for (const id of next.get(current) ?? []) {
      if (!visited.has(id)) {
        visited.add(id);
        queue.push(id);
      }
    }
  }
  return visited;
}
