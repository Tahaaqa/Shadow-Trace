import { GROUP_THRESHOLD, groupElements, groupLeaves, pluralType, applyFilters, edgeWidth, isLowConfidenceEdge, mergeGraph, nodeSize, safeExternalUrl, toCytoscapeElements } from "./graph.utils";
import { GraphEdge, GraphNode } from "./graph.model";

const node = (id: string, overrides: Partial<GraphNode> = {}): GraphNode => ({
  id,
  type: "email",
  value: id,
  confidence: 0.8,
  firstSeenAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  degree: 1,
  warning: false,
  ...overrides,
});

const edge = (id: string, from: string, to: string, overrides: Partial<GraphEdge> = {}): GraphEdge => ({
  id,
  from,
  to,
  relationship: "REL",
  confidence: 0.8,
  firstSeenAt: "2026-01-01T00:00:00.000Z",
  evidenceCount: 1,
  ...overrides,
});

describe("graph.utils", () => {
  it("mergeGraph dedupes nodes and edges by id and reports only the new ids", () => {
    const current = { nodes: [node("n1")], edges: [edge("e1", "n1", "n2")] };
    const incoming = { nodes: [node("n1"), node("n2")], edges: [edge("e1", "n1", "n2"), edge("e2", "n2", "n3")] };
    const result = mergeGraph(current, incoming);
    expect("limitExceeded" in result).toBeFalse();
    if ("limitExceeded" in result) return;
    expect(result.nodes.map((n) => n.id).sort()).toEqual(["n1", "n2"]);
    expect(result.edges.map((e) => e.id).sort()).toEqual(["e1", "e2"]);
    expect(result.newNodeIds).toEqual(["n2"]);
    expect(result.newEdgeIds).toEqual(["e2"]);
  });

  it("mergeGraph replaces existing node/edge data and enforces 500-node limit before merge", () => {
    const current = { nodes: [node("n1", { degree: 1, warning: false, confidence: 0.2 })], edges: [edge("e1", "n1", "n2", { confidence: 0.2 })] };
    const incoming = {
      nodes: [node("n1", { degree: 9, warning: true, confidence: 0.9 })],
      edges: [edge("e1", "n1", "n2", { confidence: 0.95, evidenceCount: 3 })],
    };
    const replaced = mergeGraph(current, incoming);
    expect("limitExceeded" in replaced).toBeFalse();
    if ("limitExceeded" in replaced) return;
    expect(replaced.nodes.find((n) => n.id === "n1")?.degree).toBe(9);
    expect(replaced.nodes.find((n) => n.id === "n1")?.warning).toBeTrue();
    expect(replaced.nodes.find((n) => n.id === "n1")?.confidence).toBe(0.9);
    expect(replaced.edges.find((e) => e.id === "e1")?.confidence).toBe(0.95);

    const manyCurrent = { nodes: Array.from({ length: 500 }, (_, i) => node(`c${i}`)), edges: [] as GraphEdge[] };
    const overLimit = mergeGraph(manyCurrent, { nodes: [node("new")], edges: [] });
    expect(overLimit).toEqual({ limitExceeded: true });
  });

  it("nodeSize grows with confidence; isLowConfidenceEdge is true below 0.6 and false at 0.6", () => {
    expect(nodeSize(0.9)).toBeGreaterThan(nodeSize(0.1));
    expect(isLowConfidenceEdge(0.59)).toBeTrue();
    expect(isLowConfidenceEdge(0.6)).toBeFalse();
  });

  it("safeExternalUrl accepts https and http, and returns null for javascript:, data:, vbscript: and malformed input", () => {
    expect(safeExternalUrl("https://example.com/path")).toBe("https://example.com/path");
    expect(safeExternalUrl("http://example.com")).toBe("http://example.com/");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeExternalUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeExternalUrl("not a url")).toBeNull();
  });

  it("applyFilters hides low-confidence nodes and the edges touching hidden nodes", () => {
    const nodes = [node("n1", { confidence: 0.9, type: "email" }), node("n2", { confidence: 0.2, type: "domain" }), node("n3", { confidence: 0.9, type: "domain" })];
    const edges = [edge("e1", "n1", "n2"), edge("e2", "n1", "n3")];
    const result = applyFilters(nodes, edges, { minConfidence: 0.5, enabledTypes: new Set(["email", "domain"]) });
    expect(Array.from(result.visibleNodeIds).sort()).toEqual(["n1", "n3"]);
    expect(Array.from(result.visibleEdgeIds)).toEqual(["e2"]);
  });

  it("toCytoscapeElements marks warning nodes and low-confidence edges with the right classes", () => {
    const nodes = [node("n1", { warning: true, value: "warned" }), node("n2", { warning: false })];
    const edges = [edge("e1", "n1", "n2", { confidence: 0.5 }), edge("e2", "n1", "n2", { confidence: 0.7 })];
    const els = toCytoscapeElements(nodes, edges);
    const warnNode = els.find((e) => e.data["id"] === "n1");
    const lowEdge = els.find((e) => e.data["id"] === "e1");
    const highEdge = els.find((e) => e.data["id"] === "e2");
    expect(warnNode?.classes).toContain("warning");
    expect(String(warnNode?.data["label"])).toContain("⚠ ");
    expect(lowEdge?.classes).toContain("low-confidence");
    expect(highEdge?.classes ?? "").not.toContain("low-confidence");
  });

  it("edgeWidth is 1 at or below 0.3, 4 at 1.0, clamped and monotonic", () => {
    expect(edgeWidth(0)).toBe(1);
    expect(edgeWidth(0.3)).toBe(1);
    expect(edgeWidth(0.2)).toBe(1);
    expect(edgeWidth(-5)).toBe(1);
    expect(edgeWidth(1)).toBe(4);
    expect(edgeWidth(7)).toBe(4);
    expect(edgeWidth(NaN)).toBe(1);
    expect(edgeWidth(Infinity)).toBe(1);
    let prev = 0;
    for (let i = 0; i <= 120; i++) {
      const w = edgeWidth(i / 100);
      expect(w).toBeGreaterThanOrEqual(prev);
      expect(w).toBeGreaterThanOrEqual(1);
      expect(w).toBeLessThanOrEqual(4);
      prev = w;
    }
    expect(edgeWidth(0.65)).toBeCloseTo(2.5, 5);
  });

  it("toCytoscapeElements puts the edge width in the edge data", () => {
    const els = toCytoscapeElements([node("n1"), node("n2")], [edge("e1", "n1", "n2", { confidence: 1 })]);
    const e = els.find((x) => x.data["id"] === "e1");
    expect(e?.data["width"]).toBe(4);
  });
});

describe('groupLeaves', () => {
  const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({
    id, type, value: id, confidence: 0.8, firstSeenAt: '', lastSeenAt: '', degree: 1, warning: false, ...extra,
  });
  const edge = (from: string, to: string): GraphEdge => ({ id: `${from}-${to}`, from, to, relationship: 'r', confidence: 0.8, firstSeenAt: '', evidenceCount: 1 });
  const star = (count: number, type = 'breach') => {
    const leaves = Array.from({ length: count }, (_, i) => node(`l${i}`, type, { confidence: i === 2 ? 0.95 : 0.5, warning: i === 3 }));
    return { nodes: [node('seed', 'email'), ...leaves], edges: leaves.map((l) => edge('seed', l.id)) };
  };

  it('keeps small sets as they are', () => {
    const g = star(GROUP_THRESHOLD);
    const r = groupLeaves(g.nodes, g.edges, { seedId: 'seed', expanded: new Set() });
    expect(r.groups).toEqual([]);
    expect(r.nodes.length).toBe(GROUP_THRESHOLD + 1);
  });

  it('collapses many same-type leaves on one parent into one group, and expands on request', () => {
    const g = star(216);
    const r = groupLeaves(g.nodes, g.edges, { seedId: 'seed', expanded: new Set() });
    expect(r.nodes.map((n) => n.id)).toEqual(['seed']);
    expect(r.edges).toEqual([]);
    expect(r.groups.length).toBe(1);
    expect(r.groups[0]).toEqual(jasmine.objectContaining({ id: 'group:seed:breach', parentId: 'seed', type: 'breach', maxConfidence: 0.95, warning: true }));
    expect(r.groups[0].memberIds.length).toBe(216);
    const open = groupLeaves(g.nodes, g.edges, { seedId: 'seed', expanded: new Set(['group:seed:breach']) });
    expect(open.groups).toEqual([]);
    expect(open.nodes.length).toBe(217);
  });

  it('never groups the seed, nodes with two links, or mixed types together', () => {
    const g = star(8, 'profile');
    g.nodes.push(...Array.from({ length: 3 }, (_, i) => node(`d${i}`, 'domain')));
    g.edges.push(...[0, 1, 2].map((i) => edge('seed', `d${i}`)), edge('l0', 'd0'));
    const r = groupLeaves(g.nodes, g.edges, { seedId: 'seed', expanded: new Set() });
    expect(r.groups.map((x) => x.id)).toEqual(['group:seed:profile']);
    expect(r.groups[0].memberIds).not.toContain('l0'); // l0 has two links
    expect(r.nodes.map((n) => n.id)).toEqual(jasmine.arrayContaining(['seed', 'l0', 'd0', 'd1', 'd2']));
  });

  it('group elements carry a count label and an edge to the parent', () => {
    const g = star(46, 'profile');
    const els = groupElements(groupLeaves(g.nodes, g.edges, { seedId: 'seed', expanded: new Set() }).groups);
    expect(els[0].data['label']).toBe('⚠ 46 profiles'); // one member carries a warning
    expect(els[0].data['isGroup']).toBeTrue();
    expect(els[0].classes).toBe('group profile warning');
    expect(els[1].data).toEqual(jasmine.objectContaining({ source: 'seed', target: 'group:seed:profile' }));
    expect(pluralType('breach', 2)).toBe('breaches');
    expect(pluralType('ip', 9)).toBe('IPs');
    expect(pluralType('email', 1)).toBe('email');
  });
});
