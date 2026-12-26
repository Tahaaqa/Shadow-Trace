/** GET /api/investigations/:id/report (backend report.controller.ts). */
export type ScoreBand = 'Low' | 'Moderate' | 'High' | 'Critical';
export type RecommendationPriority = 'high' | 'medium' | 'low';

export interface ScoreContribution {
  refType: 'finding' | 'entity' | string;
  refId: string;
  label: string;
  points: number;
}

export interface ScoreComponent {
  key: 'breach' | 'linkability' | 'sensitivity' | 'visibility' | 'recency' | string;
  label: string;
  weight: number;
  value: number;
  weighted: number;
  contributions: ScoreContribution[];
}

export interface ScoreConfidence {
  level: 'low' | 'medium' | 'high' | string;
  value: number;
  independentSources: number;
  limitedEvidence: boolean;
}

export interface ReportFinding {
  id: string;
  entityId: string;
  category: string;
  severity: string;
  title: string;
  source: string;
  sourceUrl: string | null;
  confidence: number;
  discoveredAt: string;
}

export interface ReportRecommendation {
  id: string;
  ruleId: string;
  title: string;
  description: string;
  priority: RecommendationPriority | string;
  findingIds: string[];
  entityIds: string[];
  affectedCount: number;
}

export interface ReportHistoryEntry {
  at: string;
  from: number | null;
  to: number | null;
}

export interface ReportCoverage {
  provider: string;
  status: 'completed' | 'failed' | 'skipped' | string;
  at: string;
}

export interface InvestigationReport {
  investigationId: string;
  generatedAt: string;
  modelVersion: string;
  mode: 'synthetic' | string;
  disclaimer: string;
  score: {
    value: number;
    band: ScoreBand | string;
    confidence: ScoreConfidence;
    components: ScoreComponent[];
  };
  previous: { value: number; band: ScoreBand | string | null; at: string } | null;
  delta: number | null;
  history: ReportHistoryEntry[];
  findings: ReportFinding[];
  recommendations: ReportRecommendation[];
  /** Sources checked by the latest scan (absent on older API versions). */
  coverage?: ReportCoverage[];
  truncated: boolean;
}
