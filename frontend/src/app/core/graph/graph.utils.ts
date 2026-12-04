import { GraphEdge, GraphNode } from "./graph.model";

export interface CytoscapeElement {
  data: Record<string, string | number | boolean>;
  classes?: string;
}

export interface MergeGraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  newNodeIds: string[];
  newEdgeIds: string[];
}

export const nodeSize = (confidence: number): number => {
  const c = Math.max(0, Math.min(1, confidence));
  return 24 + c * 36;
};

/** Edge width in px from confidence: 1px at 0.3 or less, linear up to 4px at 1.0, clamped. NaN gives 1px. */
export const edgeWidth = (confidence: number): number => {
  const c = typeof confidence === "number" && Number.isFinite(confidence) ? confidence : 0;
  if (c <= 0.3) return 1;
  if (c >= 1) return 4;
  return 1 + ((c - 0.3) / 0.7) * 3;
};

export const isLowConfidenceEdge = (confidence: number): boolean => confidence < 0.6;

export const safeExternalUrl = (url: string): string | null => {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
};

export const mergeGraph = (
  current: { nodes: GraphNode[]; edges: GraphEdge[] },
  incoming: { nodes: GraphNode[]; edges: GraphEdge[] },
  maxNodes = 500
): MergeGraphResult | { limitExceeded: true } => {
  const nodeMap = new Map(current.nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(current.edges.map((e) => [e.id, e]));
  const newNodeIds: string[] = [];
  const newEdgeIds: string[] = [];

  for (const node of incoming.nodes) {
    if (!nodeMap.has(node.id)) newNodeIds.push(node.id);
    nodeMap.set(node.id, { ...node }); // incoming replaces existing
  }
  for (const edge of incoming.edges) {
    if (!edgeMap.has(edge.id)) newEdgeIds.push(edge.id);
    edgeMap.set(edge.id, { ...edge }); // incoming replaces existing
  }

  const mergedNodes = Array.from(nodeMap.values());
  if (mergedNodes.length > maxNodes) {
    return { limitExceeded: true };
  }

  return {
    nodes: mergedNodes,
    edges: Array.from(edgeMap.values()),
    newNodeIds,
    newEdgeIds,
  };
};

export const applyFilters = (
  nodes: GraphNode[],
  edges: GraphEdge[],
  options: { minConfidence: number; enabledTypes: Set<string> }
): { visibleNodeIds: Set<string>; visibleEdgeIds: Set<string> } => {
  const visibleNodeIds = new Set(
    nodes
      .filter((n) => n.confidence >= options.minConfidence && options.enabledTypes.has(n.type))
      .map((n) => n.id)
  );
  const visibleEdgeIds = new Set(
    edges
      .filter((e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to))
      .map((e) => e.id)
  );
  return { visibleNodeIds, visibleEdgeIds };
};

const truncateLabel = (value: string, max = 28): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

export const toCytoscapeElements = (nodes: GraphNode[], edges: GraphEdge[]): CytoscapeElement[] => {
  const nodeElements: CytoscapeElement[] = nodes.map((node) => {
    const classes = [node.type, node.warning ? "warning" : ""].filter(Boolean).join(" ");
    return {
      data: {
        id: node.id,
        label: `${node.warning ? "⚠ " : ""}${truncateLabel(node.value)}`,
        fullValue: node.value,
        type: node.type,
        confidence: node.confidence,
        warning: node.warning,
        size: nodeSize(node.confidence),
      },
      classes,
    };
  });

  const edgeElements: CytoscapeElement[] = edges.map((edge) => {
    const classes = isLowConfidenceEdge(edge.confidence) ? "low-confidence" : "";
    return {
      data: {
        id: edge.id,
        source: edge.from,
        target: edge.to,
        relationship: edge.relationship,
        confidence: edge.confidence,
        evidenceCount: edge.evidenceCount,
        width: edgeWidth(edge.confidence),
      },
      classes,
    };
  });

  return [...nodeElements, ...edgeElements];
};
