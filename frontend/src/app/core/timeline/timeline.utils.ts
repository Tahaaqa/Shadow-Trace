import { finiteOrNull, formatNumber, isObjectId, truncate } from '../text.utils';
import { ChangeSummary, EventDescription, ScanCounts, ScanGroup } from './timeline.models';

export const MAX_TEXT = 80;

type Payload = Record<string, unknown>;

const asRecord = (value: unknown): Payload =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Payload) : {};

const str = (p: Payload, key: string): string => {
  const v = p[key];
  return typeof v === 'string' ? truncate(v.trim(), MAX_TEXT) : '';
};

const positiveInt = (p: Payload, key: string): number | null => {
  const v = finiteOrNull(p[key]);
  return v !== null && v >= 0 && Number.isInteger(v) ? v : null;
};

const scanNumberDetail = (p: Payload): string => {
  const n = positiveInt(p, 'scanNumber');
  return n !== null && n > 0 ? `Scan #${n}` : '';
};

const PROVIDER_NAMES: Record<string, string> = { spiderfoot: 'SpiderFoot', xposedornot: 'XposedOrNot', maigret: 'Maigret', synthetic: 'Synthetic' };
const providerLabel = (p: Payload): string => {
  const v = p['provider'];
  return typeof v === 'string' && PROVIDER_NAMES[v] ? PROVIDER_NAMES[v] : 'unknown source';
};

const BANDS = ['Low', 'Moderate', 'High', 'Critical'];
const band = (p: Payload, key: string): string => {
  const v = p[key];
  return typeof v === 'string' && BANDS.includes(v) ? v : '';
};

const describe = (icon: string, label: string, detail = '', extra: Partial<EventDescription> = {}): EventDescription => ({
  icon,
  label: truncate(label, MAX_TEXT),
  detail: truncate(detail, MAX_TEXT),
  reportFragment: null,
  graphRelated: false,
  ...extra,
});

/**
 * Text for one timeline event. Reads only whitelisted payload fields per type, truncates every
 * string to 80 characters and never throws. Internal keys (such as "breach-1") are never shown.
 */
export const describeEvent = (event: unknown): EventDescription => {
  try {
    const e = asRecord(event);
    const type = typeof e['type'] === 'string' ? e['type'] : '';
    const p = asRecord(e['payload']);

    switch (type) {
      case 'SCAN_STARTED':
        return describe('▶', 'Scan started', scanNumberDetail(p));
      case 'SCAN_COMPLETED':
        return describe('✓', 'Scan completed', scanNumberDetail(p));
      case 'SCAN_FAILED': {
        const reason = p['reason'] === 'interrupted' ? 'Interrupted by server restart' : '';
        return describe('✕', 'Scan failed', reason);
      }
      case 'ENTITY_DISCOVERED': {
        const t = str(p, 'type');
        return describe('＋', t ? `New ${t} discovered` : 'New entity discovered', '', { graphRelated: true });
      }
      case 'RELATIONSHIP_INFERRED': {
        const r = str(p, 'relationship');
        return describe('↔', r ? `New relationship: ${r}` : 'New relationship inferred', '', { graphRelated: true });
      }
      case 'BREACH_FOUND': {
        const fid = p['findingId'];
        return describe('⚠', 'Breach finding recorded', '', { reportFragment: isObjectId(fid) ? `finding-${fid}` : null });
      }
      case 'FINDING_REMOVED':
        return describe('－', 'Finding removed', str(p, 'title'));
      case 'SCORE_CHANGED': {
        const from = finiteOrNull(p['from']);
        const to = finiteOrNull(p['to']);
        const bandTo = band(p, 'bandTo');
        const detail = `Score ${formatNumber(from)} → ${formatNumber(to)}${bandTo ? ` (${bandTo})` : ''}`;
        return describe('◆', 'Score changed', detail);
      }
      case 'PROVIDER_COMPLETED': {
        const n = positiveInt(p, 'findings');
        return describe('✓', `Source checked: ${providerLabel(p)}`, n === null ? '' : `${n} finding(s)`);
      }
      case 'PROVIDER_FAILED':
        return describe('✕', `Source failed: ${providerLabel(p)}`, str(p, 'reason'));
      case 'PROVIDER_SKIPPED':
        return describe('–', `Source skipped: ${providerLabel(p)}`, str(p, 'reason'));
      case 'RECOMMENDATION_GENERATED': {
        const n = positiveInt(p, 'count');
        return describe('☰', 'Recommendations updated', n === null ? '' : `${n} recommendation(s)`);
      }
      default:
        return describe('•', 'Other event');
    }
  } catch {
    return describe('•', 'Other event');
  }
};

const emptyCounts = (): ScanCounts => ({ newEntities: 0, newRelationships: 0, newBreaches: 0, removedFindings: 0 });

interface Sortable { type: string; payload: Payload; createdAt: string; t: number; id: string; idx: number }

const toSortable = (events: unknown): Sortable[] => {
  if (!Array.isArray(events)) return [];
  const out: Sortable[] = [];
  events.forEach((raw, idx) => {
    const e = asRecord(raw);
    const createdAt = typeof e['createdAt'] === 'string' ? e['createdAt'] : '';
    const t = Date.parse(createdAt);
    if (!Number.isFinite(t)) return; // undatable events cannot be placed in a scan
    out.push({
      type: typeof e['type'] === 'string' ? e['type'] : '',
      payload: asRecord(e['payload']),
      createdAt,
      t,
      id: typeof e['id'] === 'string' ? e['id'] : '',
      idx,
    });
  });
  // createdAt order; ties by id (ObjectIds grow over time), then by input order
  return out.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.idx - b.idx);
};

/**
 * Groups events into scans by createdAt order: a group runs from SCAN_STARTED to SCAN_COMPLETED or
 * SCAN_FAILED. Events before the first SCAN_STARTED that end with a completion form a partial group.
 * A group without an end is "running" if it is the last one, otherwise "incomplete".
 */
export const groupByScan = (events: unknown): ScanGroup[] => {
  const sorted = toSortable(events);
  const groups: ScanGroup[] = [];
  let open: ScanGroup | null = null;
  let leading: ScanGroup | null = { startedAt: null, endedAt: null, status: 'running', counts: emptyCounts(), scoreChange: null, partial: true };

  const close = (g: ScanGroup) => groups.push(g);

  for (const ev of sorted) {
    if (ev.type === 'SCAN_STARTED') {
      if (open) {
        open.status = 'incomplete';
        close(open);
      }
      leading = null;
      open = { startedAt: ev.createdAt, endedAt: null, status: 'running', counts: emptyCounts(), scoreChange: null, partial: false };
      continue;
    }
    const g: ScanGroup | null = open ?? leading;
    if (!g) continue;
    switch (ev.type) {
      case 'ENTITY_DISCOVERED': g.counts.newEntities++; break;
      case 'RELATIONSHIP_INFERRED': g.counts.newRelationships++; break;
      case 'BREACH_FOUND': g.counts.newBreaches++; break;
      case 'FINDING_REMOVED': g.counts.removedFindings++; break;
      case 'SCORE_CHANGED': {
        const from = finiteOrNull(ev.payload['from']);
        const to = finiteOrNull(ev.payload['to']);
        g.scoreChange = g.scoreChange ? { from: g.scoreChange.from, to } : { from, to };
        break;
      }
      case 'SCAN_COMPLETED':
      case 'SCAN_FAILED':
        g.status = ev.type === 'SCAN_COMPLETED' ? 'completed' : 'failed';
        g.endedAt = ev.createdAt;
        close(g);
        if (g === open) open = null;
        else leading = null;
        break;
      default:
        break;
    }
  }
  if (open) close(open);
  return groups;
};

/** Counts and score change of the most recent completed scan, or null when there is none. */
export const latestChangeSummary = (events: unknown): ChangeSummary | null => {
  const groups = groupByScan(events);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g.status === 'completed') {
      return { startedAt: g.startedAt, endedAt: g.endedAt, counts: { ...g.counts }, scoreChange: g.scoreChange ? { ...g.scoreChange } : null, partial: g.partial };
    }
  }
  return null;
};
