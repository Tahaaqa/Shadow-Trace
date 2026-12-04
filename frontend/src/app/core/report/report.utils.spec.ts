import { ReportFinding, ReportRecommendation } from './report.models';
import { deltaView, findingAnchorId, relatedFindings, scoreToArc, uniqueRecommendations } from './report.utils';

const HEX1 = '111111111111111111111111';
const HEX2 = '222222222222222222222222';

describe('scoreToArc', () => {
  it('0 ends at the left end', () => {
    const a = scoreToArc(0);
    expect(a.value).toBe(0);
    expect([a.x, a.y]).toEqual([20, 100]);
  });

  it('50 ends at the top', () => {
    const a = scoreToArc(50);
    expect(a.value).toBe(50);
    expect([a.x, a.y]).toEqual([100, 20]);
    expect(a.path).toBe('M 20 100 A 80 80 0 0 1 100 20');
  });

  it('100 ends at the right end', () => {
    const a = scoreToArc(100);
    expect(a.value).toBe(100);
    expect([a.x, a.y]).toEqual([180, 100]);
  });

  it('clamps out-of-range and NaN input to 0..100', () => {
    expect(scoreToArc(-20).value).toBe(0);
    expect(scoreToArc(250).value).toBe(100);
    expect(scoreToArc(NaN).value).toBe(0);
    expect(scoreToArc(Infinity).value).toBe(0);
    expect(scoreToArc('70' as unknown).value).toBe(0);
    expect(scoreToArc(undefined).value).toBe(0);
    expect(scoreToArc(250).path).toBe(scoreToArc(100).path);
    expect(scoreToArc(NaN).path).not.toContain('NaN');
  });
});

describe('report helpers', () => {
  const finding = (id: string, title: string): ReportFinding => ({
    id, entityId: 'e', category: 'breach', severity: 'high', title, source: 's', sourceUrl: null, confidence: 0.9, discoveredAt: '2026-01-01T00:00:00Z',
  });
  const rec = (ruleId: string, title: string, findingIds: string[] = []): ReportRecommendation => ({
    id: ruleId, ruleId, title, description: 'd', priority: 'high', findingIds, entityIds: [], affectedCount: findingIds.length,
  });

  it('findingAnchorId only accepts 24 hex characters', () => {
    expect(findingAnchorId(HEX1)).toBe(`finding-${HEX1}`);
    expect(findingAnchorId('x" onmouseover="alert(1)')).toBeNull();
    expect(findingAnchorId(HEX1 + 'a')).toBeNull();
    expect(findingAnchorId(null)).toBeNull();
  });

  it('relatedFindings looks up titles and uses "other related item" for unknown ids', () => {
    const out = relatedFindings(rec('r', 'T', [HEX1, HEX2, HEX1]), [finding(HEX1, 'Known')]);
    expect(out).toEqual([
      { title: 'Known', anchor: `finding-${HEX1}` },
      { title: 'other related item', anchor: null },
    ]);
    expect(relatedFindings({ findingIds: null } as any, null as any)).toEqual([]);
  });

  it('uniqueRecommendations keeps one per rule and never repeats a title', () => {
    const out = uniqueRecommendations([rec('a', 'Same'), rec('b', 'Same'), rec('a', 'Other'), rec('c', 'Third'), null, { title: 5 }]);
    expect(out.map((r) => r.title)).toEqual(['Same', 'Third']);
  });

  it('deltaView shows an arrow and a sign as text, n/a for missing', () => {
    expect(deltaView(5)).toEqual(jasmine.objectContaining({ arrow: '↑', text: '+5' }));
    expect(deltaView(-3)).toEqual(jasmine.objectContaining({ arrow: '↓', text: '-3' }));
    expect(deltaView(0)).toEqual(jasmine.objectContaining({ arrow: '→', text: '0' }));
    expect(deltaView(null).text).toBe('n/a');
    expect(deltaView(NaN).text).toBe('n/a');
  });
});
