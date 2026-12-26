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

/** More leaves than this of one type on one parent are shown as a single group node. */
export const GROUP_THRESHOLD = 6;

export interface LeafGroup {
  /** "group:<parentId>:<type>" */
  id: string;
  parentId: string;
  type: string;
  memberIds: string[];
  maxConfidence: number;
  warning: boolean;
}

export const groupId = (parentId: string, type: string): string => `group:${parentId}:${type}`;

const PLURALS: Readonly<Record<string, string>> = { ip: "IPs", breach: "breaches" };
export const pluralType = (type: string, count: number): string =>
  count === 1 ? type : PLURALS[type] ?? (/(s|x|ch|sh)$/.test(type) ? `${type}es` : `${type}s`);

/**
 * Collapse leaf nodes (exactly one connection, never the seed) that share a parent and a type into one group
 * when there are more than `threshold` of them and the group is not in `expanded`. Members and their edges are
 * removed from the returned nodes/edges; everything else is returned unchanged.
 */
export const groupLeaves = (
  nodes: GraphNode[],
  edges: GraphEdge[],
  opts: { seedId?: string | null; expanded: ReadonlySet<string>; threshold?: number }
): { nodes: GraphNode[]; edges: GraphEdge[]; groups: LeafGroup[] } => {
  const threshold = opts.threshold ?? GROUP_THRESHOLD;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    for (const end of [e.from, e.to]) links.set(end, [...(links.get(end) ?? []), e]);
  }
  const candidates = new Map<string, { parentId: string; type: string; members: GraphNode[]; edgeIds: string[] }>();
  for (const n of nodes) {
    const own = links.get(n.id) ?? [];
    if (n.id === opts.seedId || own.length !== 1) continue;
    const parentId = own[0].from === n.id ? own[0].to : own[0].from;
    const key = groupId(parentId, n.type);
    const c = candidates.get(key) ?? { parentId, type: n.type, members: [], edgeIds: [] };
    c.members.push(n);
    c.edgeIds.push(own[0].id);
    candidates.set(key, c);
  }
  const groups: LeafGroup[] = [];
  const hiddenNodes = new Set<string>();
  const hiddenEdges = new Set<string>();
  for (const [id, c] of candidates) {
    if (c.members.length <= threshold || opts.expanded.has(id)) continue;
    // a parent that is itself grouped away would leave the group floating: keep those expanded
    groups.push({
      id,
      parentId: c.parentId,
      type: c.type,
      memberIds: c.members.map((m) => m.id),
      maxConfidence: Math.max(...c.members.map((m) => m.confidence)),
      warning: c.members.some((m) => m.warning),
    });
    c.members.forEach((m) => hiddenNodes.add(m.id));
    c.edgeIds.forEach((e) => hiddenEdges.add(e));
  }
  const live = groups.filter((g) => !hiddenNodes.has(g.parentId));
  if (live.length !== groups.length) {
    return groupLeaves(nodes, edges, { ...opts, expanded: new Set([...opts.expanded, ...groups.filter((g) => hiddenNodes.has(g.parentId)).map((g) => g.id)]) });
  }
  return {
    nodes: nodes.filter((n) => !hiddenNodes.has(n.id)),
    edges: edges.filter((e) => !hiddenEdges.has(e.id)),
    groups,
  };
};

/** Cytoscape elements for group nodes and their edge to the parent. */
export const groupElements = (groups: LeafGroup[]): CytoscapeElement[] =>
  groups.flatMap((g): CytoscapeElement[] => [
    {
      data: {
        id: g.id,
        label: `${g.warning ? "⚠ " : ""}${g.memberIds.length} ${pluralType(g.type, g.memberIds.length)}`,
        type: g.type,
        isGroup: true,
        parentId: g.parentId,
        count: g.memberIds.length,
        confidence: g.maxConfidence,
        size: Math.min(90, 44 + Math.sqrt(g.memberIds.length) * 4),
      },
      classes: ["group", g.type, g.warning ? "warning" : ""].filter(Boolean).join(" "),
    },
    {
      data: { id: `${g.id}:edge`, source: g.parentId, target: g.id, relationship: "group", confidence: g.maxConfidence, evidenceCount: 0, width: 3 },
      classes: "group-edge",
    },
  ]);
