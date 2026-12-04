export interface GraphNode {
  id: string;
  type: string;
  value: string;
  confidence: number;
  firstSeenAt: string;
  lastSeenAt: string;
  degree: number;
  warning: boolean;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relationship: string;
  confidence: number;
  firstSeenAt: string;
  evidenceCount: number;
}

export interface GraphResponse {
  seedId: string;
  truncated: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface EntityFinding {
  id: string;
  category: string;
  severity: string;
  title: string;
  source: string;
  sourceUrl: string;
  confidence: number;
  discoveredAt: string;
}

export interface EntityEvidence {
  id: string;
  title: string;
  source: string;
  sourceUrl: string;
  confidence: number;
}

export interface EntityConnection {
  edgeId: string;
  relationship: string;
  confidence: number;
  direction: string;
  other: { id: string; type: string; value: string };
  evidence: EntityEvidence[];
}

export interface EntityDetail {
  entity: {
    id: string;
    type: string;
    value: string;
    confidence: number;
    firstSeenAt: string;
    lastSeenAt: string;
  };
  findings: EntityFinding[];
  connections: EntityConnection[];
}
