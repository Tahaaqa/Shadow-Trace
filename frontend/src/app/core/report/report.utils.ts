import { finiteOrNull, isObjectId, truncate } from '../text.utils';
import { ReportFinding, ReportRecommendation } from './report.models';

export const GAUGE = { cx: 100, cy: 100, r: 80 } as const;

const round2 = (n: number): number => Math.round(n * 100) / 100;

export const clampScore = (value: unknown): number => {
  const n = finiteOrNull(value);
  if (n === null) return 0;
  return Math.min(100, Math.max(0, n));
};

export interface Arc {
  /** Value clamped to 0..100 (NaN / non-numbers become 0). */
  value: number;
  /** End point of the arc. */
  x: number;
  y: number;
  /** SVG path "d" for the filled part of the semicircle, from the left end clockwise over the top. */
  path: string;
}

/** Semicircle gauge geometry: 0 is the left end, 50 the top, 100 the right end. */
export const scoreToArc = (input: unknown): Arc => {
  const value = clampScore(input);
  const { cx, cy, r } = GAUGE;
  const theta = Math.PI - (value / 100) * Math.PI;
  const x = round2(cx + r * Math.cos(theta));
  const y = round2(cy - r * Math.sin(theta));
  const startX = cx - r;
  const path = `M ${startX} ${cy} A ${r} ${r} 0 0 1 ${x} ${y}`;
  return { value, x, y, path };
};

/** Element id for a finding row, only for a 24-hex id. */
export const findingAnchorId = (id: unknown): string | null => (isObjectId(id) ? `finding-${id}` : null);

export interface RelatedFinding {
  title: string;
  anchor: string | null;
}

export const OTHER_RELATED_ITEM = 'other related item';

/** Titles of the findings a recommendation refers to; ids not in the (max 100) findings list become "other related item". */
export const relatedFindings = (rec: ReportRecommendation, findings: ReportFinding[]): RelatedFinding[] => {
  const ids = Array.isArray(rec?.findingIds) ? rec.findingIds : [];
  const byId = new Map<string, ReportFinding>();
  for (const f of Array.isArray(findings) ? findings : []) {
    if (f && typeof f.id === 'string') byId.set(f.id, f);
  }
  const seen = new Set<string>();
  const out: RelatedFinding[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    seen.add(id);
    const f = byId.get(id);
    const title = f ? truncate(typeof f.title === 'string' ? f.title : '', 120) : '';
    out.push(f && title ? { title, anchor: findingAnchorId(f.id) } : { title: OTHER_RELATED_ITEM, anchor: null });
  }
  return out;
};

/** One recommendation per rule id and never two with the same title. */
export const uniqueRecommendations = (recs: unknown): ReportRecommendation[] => {
  if (!Array.isArray(recs)) return [];
  const ids = new Set<string>();
  const titles = new Set<string>();
  const out: ReportRecommendation[] = [];
  for (const r of recs as ReportRecommendation[]) {
    if (!r || typeof r !== 'object' || typeof r.title !== 'string' || !r.title.trim()) continue;
    const key = typeof r.ruleId === 'string' && r.ruleId ? r.ruleId : typeof r.id === 'string' ? r.id : '';
    const title = r.title.trim();
    if ((key && ids.has(key)) || titles.has(title)) continue;
    if (key) ids.add(key);
    titles.add(title);
    out.push(r);
  }
  return out;
};

export const PRIORITY_VIEW: Record<string, { icon: string; text: string }> = {
  high: { icon: '▲', text: 'High priority' },
  medium: { icon: '■', text: 'Medium priority' },
  low: { icon: '▽', text: 'Low priority' },
};
export const priorityView = (p: unknown): { icon: string; text: string } =>
  (typeof p === 'string' && PRIORITY_VIEW[p]) || { icon: '•', text: 'Priority unknown' };

export const BAND_VIEW: Record<string, { icon: string; text: string }> = {
  Low: { icon: '○', text: 'Low' },
  Moderate: { icon: '◐', text: 'Moderate' },
  High: { icon: '●', text: 'High' },
  Critical: { icon: '⚠', text: 'Critical' },
};
export const bandView = (b: unknown): { icon: string; text: string } =>
  (typeof b === 'string' && BAND_VIEW[b]) || { icon: '?', text: 'Unknown' };

/** Arrow and signed text for a score delta; "n/a" for anything that is not a finite number. */
export const deltaView = (delta: unknown): { arrow: string; text: string; label: string } => {
  const d = finiteOrNull(delta);
  if (d === null) return { arrow: '', text: 'n/a', label: 'no change data' };
  const r = Math.round(d * 10) / 10;
  if (r > 0) return { arrow: '↑', text: `+${r}`, label: 'increased' };
  if (r < 0) return { arrow: '↓', text: `${r}`, label: 'decreased' };
  return { arrow: '→', text: '0', label: 'unchanged' };
};

/** The string when it is a parsable date, otherwise null (the date pipe throws on invalid input). */
export const validDate = (v: unknown): string | null =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
