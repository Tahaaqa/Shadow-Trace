/** One item of GET /api/investigations/:id/timeline. The payload shape is NOT trusted. */
export interface TimelineEvent {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface TimelineResponse {
  items: TimelineEvent[];
  page: number;
  limit: number;
  total: number;
}

export type TimelineOrder = 'asc' | 'desc';

export interface EventDescription {
  icon: string;
  label: string;
  detail: string;
  /** Fragment for /report/:id#finding-<id>, only for a valid 24-hex finding id. */
  reportFragment: string | null;
  /** True when the event relates to the graph (entity or relationship). */
  graphRelated: boolean;
}

export interface ScanCounts {
  newEntities: number;
  newRelationships: number;
  newBreaches: number;
  removedFindings: number;
}

export type ScanGroupStatus = 'completed' | 'failed' | 'running' | 'incomplete';

export interface ScanGroup {
  /** null when the SCAN_STARTED event is not in the given events (partial group). */
  startedAt: string | null;
  endedAt: string | null;
  status: ScanGroupStatus;
  counts: ScanCounts;
  scoreChange: { from: number | null; to: number | null } | null;
  /** True when the start of the scan was not in the events, so counts may be incomplete. */
  partial: boolean;
}

export interface ChangeSummary {
  startedAt: string | null;
  endedAt: string | null;
  counts: ScanCounts;
  scoreChange: { from: number | null; to: number | null } | null;
  partial: boolean;
}
