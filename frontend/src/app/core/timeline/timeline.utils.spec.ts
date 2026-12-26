import { describeEvent, groupByScan, latestChangeSummary } from './timeline.utils';

const HEX = 'abcdefabcdefabcdefabcdef';
let seq = 0;
const ev = (type: string, payload: unknown, createdAt: string) => ({ id: `id${String(seq++).padStart(4, '0')}`, type, payload, createdAt });
const t = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString();

describe('describeEvent', () => {
  it('describes every known type with an icon and a text label', () => {
    const types = ['SCAN_STARTED', 'ENTITY_DISCOVERED', 'RELATIONSHIP_INFERRED', 'BREACH_FOUND', 'FINDING_REMOVED', 'SCORE_CHANGED', 'RECOMMENDATION_GENERATED', 'SCAN_COMPLETED', 'SCAN_FAILED', 'PROVIDER_COMPLETED', 'PROVIDER_FAILED', 'PROVIDER_SKIPPED'];
    const labels = new Set<string>();
    for (const type of types) {
      const d = describeEvent({ type, payload: {} });
      expect(d.icon.length).toBeGreaterThan(0);
      expect(d.label.length).toBeGreaterThan(0);
      expect(d.label).not.toBe('Other event');
      labels.add(d.label);
    }
    expect(labels.size).toBe(types.length);
  });

  it('uses only whitelisted fields per type', () => {
    expect(describeEvent({ type: 'ENTITY_DISCOVERED', payload: { type: 'profile', entityId: HEX, secret: 'x' } }).label).toBe('New profile discovered');
    expect(describeEvent({ type: 'RELATIONSHIP_INFERRED', payload: { relationship: 'HAS_PROFILE', edgeId: HEX } }).label).toBe('New relationship: HAS_PROFILE');
    const breach = describeEvent({ type: 'BREACH_FOUND', payload: { findingId: HEX, key: 'breach-1', category: 'breach' } });
    expect(breach.label).toBe('Breach finding recorded');
    expect(breach.detail).toBe('');
    expect(JSON.stringify(breach)).not.toContain('breach-1');
    expect(breach.reportFragment).toBe(`finding-${HEX}`);
    const removed = describeEvent({ type: 'FINDING_REMOVED', payload: { title: 'Old profile', key: 'profile-3', findingId: HEX } });
    expect(removed.detail).toBe('Old profile');
    expect(JSON.stringify(removed)).not.toContain('profile-3');
    expect(describeEvent({ type: 'SCORE_CHANGED', payload: { from: 40, to: 55, bandTo: 'High', components: { a: 1 } } }).detail).toBe('Score 40 → 55 (High)');
    expect(describeEvent({ type: 'SCORE_CHANGED', payload: { from: null, to: 55, bandTo: '<b>x</b>' } }).detail).toBe('Score n/a → 55');
    expect(describeEvent({ type: 'RECOMMENDATION_GENERATED', payload: { count: 4, idsHash: 'deadbeef' } }).detail).toBe('4 recommendation(s)');
    expect(describeEvent({ type: 'SCAN_STARTED', payload: { scanNumber: 2, scanId: HEX } }).detail).toBe('Scan #2');
    expect(describeEvent({ type: 'SCAN_FAILED', payload: { reason: 'interrupted' } }).detail).toBe('Interrupted by server restart');
    expect(describeEvent({ type: 'SCAN_FAILED', payload: { reason: 'some internal stack trace' } }).detail).toBe('');
  });

  it('only links a breach finding when the id is exactly 24 hex characters', () => {
    for (const bad of ['abc', HEX + '0', 'zzzzzzzzzzzzzzzzzzzzzzzz', 123, null, '../../admin']) {
      expect(describeEvent({ type: 'BREACH_FOUND', payload: { findingId: bad } }).reportFragment).toBeNull();
    }
  });

  it('truncates every string to 80 characters', () => {
    const long = 'x'.repeat(500);
    for (const d of [
      describeEvent({ type: 'FINDING_REMOVED', payload: { title: long } }),
      describeEvent({ type: 'ENTITY_DISCOVERED', payload: { type: long } }),
      describeEvent({ type: 'RELATIONSHIP_INFERRED', payload: { relationship: long } }),
    ]) {
      expect(d.label.length).toBeLessThanOrEqual(80);
      expect(d.detail.length).toBeLessThanOrEqual(80);
    }
  });

  it('never throws on missing or odd payloads', () => {
    const odd: unknown[] = [
      undefined, null, 42, 'str', [], { type: 'SCAN_STARTED' }, { type: 'SCORE_CHANGED', payload: null },
      { type: 'SCORE_CHANGED', payload: { from: 'NaN', to: NaN } }, { type: 'FINDING_REMOVED', payload: { title: { nested: true } } },
      { type: 'ENTITY_DISCOVERED', payload: [1, 2] }, { type: 'RECOMMENDATION_GENERATED', payload: { count: -3 } },
      { type: 42, payload: {} },
    ];
    const getterBomb = { type: 'FINDING_REMOVED', get payload() { throw new Error('boom'); } };
    odd.push(getterBomb);
    for (const o of odd) {
      expect(() => describeEvent(o)).not.toThrow();
      const d = describeEvent(o);
      expect(d.detail).not.toContain('NaN');
      expect(d.detail).not.toContain('null');
      expect(d.detail).not.toContain('[object');
    }
    expect(describeEvent({ type: 'SCORE_CHANGED', payload: { from: 'NaN', to: NaN } }).detail).toBe('Score n/a → n/a');
  });

  it('unknown type gives a generic label', () => {
    expect(describeEvent({ type: 'SOMETHING_NEW', payload: { title: 'x' } })).toEqual(jasmine.objectContaining({ label: 'Other event', detail: '' }));
  });

  it('a payload containing <script> stays plain text', () => {
    const d = describeEvent({ type: 'FINDING_REMOVED', payload: { title: '<script>alert(1)</script>' } });
    expect(d.detail).toBe('<script>alert(1)</script>');
  });
});

describe('groupByScan / latestChangeSummary', () => {
  const scan1 = () => [
    ev('SCAN_STARTED', { scanId: HEX, scanNumber: 1 }, t(0)),
    ev('ENTITY_DISCOVERED', { type: 'email' }, t(1)),
    ev('ENTITY_DISCOVERED', { type: 'profile' }, t(1)),
    ev('RELATIONSHIP_INFERRED', { relationship: 'HAS_PROFILE' }, t(1)),
    ev('BREACH_FOUND', { findingId: HEX }, t(2)),
    ev('SCORE_CHANGED', { from: null, to: 50 }, t(3)),
    ev('RECOMMENDATION_GENERATED', { count: 4 }, t(3)),
    ev('SCAN_COMPLETED', { scanId: HEX }, t(4)),
  ];
  const scan2 = () => [
    ev('SCAN_STARTED', {}, t(10)),
    ev('ENTITY_DISCOVERED', {}, t(11)),
    ev('FINDING_REMOVED', { title: 'Synthetic domain association' }, t(12)),
    ev('SCORE_CHANGED', { from: 50, to: 47 }, t(13)),
    ev('SCAN_COMPLETED', {}, t(14)),
  ];

  it('no scans at all', () => {
    expect(groupByScan([])).toEqual([]);
    expect(groupByScan(null)).toEqual([]);
    expect(latestChangeSummary([])).toBeNull();
    expect(latestChangeSummary([ev('ENTITY_DISCOVERED', {}, t(1))])).toBeNull();
  });

  it('two scans, in any input order (newest first from the API)', () => {
    const events = [...scan1(), ...scan2()].reverse();
    const groups = groupByScan(events);
    expect(groups.length).toBe(2);
    expect(groups[0]).toEqual({
      startedAt: t(0), endedAt: t(4), status: 'completed', partial: false,
      counts: { newEntities: 2, newRelationships: 1, newBreaches: 1, removedFindings: 0 },
      scoreChange: { from: null, to: 50 },
    });
    expect(groups[1].counts).toEqual({ newEntities: 1, newRelationships: 0, newBreaches: 0, removedFindings: 1 });
    expect(groups[1].scoreChange).toEqual({ from: 50, to: 47 });
    const s = latestChangeSummary(events)!;
    expect(s.counts.removedFindings).toBe(1);
    expect(s.scoreChange).toEqual({ from: 50, to: 47 });
    expect(s.partial).toBeFalse();
  });

  it('does not rely on payload fields (scanId missing everywhere)', () => {
    const events = [...scan1(), ...scan2()].map((e) => ({ ...e, payload: undefined }));
    const groups = groupByScan(events);
    expect(groups.map((g) => g.status)).toEqual(['completed', 'completed']);
    expect(groups[1].scoreChange).toEqual({ from: null, to: null });
  });

  it('a failed scan is grouped but the summary uses the last completed one', () => {
    const failed = [
      ev('SCAN_STARTED', {}, t(20)),
      ev('ENTITY_DISCOVERED', {}, t(21)),
      ev('SCAN_FAILED', { reason: 'failed' }, t(22)),
    ];
    const groups = groupByScan([...scan1(), ...failed]);
    expect(groups.map((g) => g.status)).toEqual(['completed', 'failed']);
    expect(groups[1].endedAt).toBe(t(22));
    expect(latestChangeSummary([...scan1(), ...failed])!.endedAt).toBe(t(4));
  });

  it('a scan still running (no end)', () => {
    const running = [ev('SCAN_STARTED', {}, t(30)), ev('ENTITY_DISCOVERED', {}, t(31))];
    const groups = groupByScan([...scan1(), ...running]);
    expect(groups.length).toBe(2);
    expect(groups[1]).toEqual(jasmine.objectContaining({ status: 'running', endedAt: null }));
    expect(groups[1].counts.newEntities).toBe(1);
    expect(latestChangeSummary([...scan1(), ...running])!.endedAt).toBe(t(4));
    expect(latestChangeSummary(running)).toBeNull();
  });

  it('a start followed by another start marks the first one incomplete', () => {
    const groups = groupByScan([ev('SCAN_STARTED', {}, t(0)), ev('SCAN_STARTED', {}, t(5)), ev('SCAN_COMPLETED', {}, t(6))]);
    expect(groups.map((g) => g.status)).toEqual(['incomplete', 'completed']);
  });

  it('is partial when the latest SCAN_STARTED is outside the window', () => {
    const cut = scan2().slice(2); // start and the first event are not in the 100-event window
    const s = latestChangeSummary(cut)!;
    expect(s.partial).toBeTrue();
    expect(s.startedAt).toBeNull();
    expect(s.counts.removedFindings).toBe(1);
  });

  it('ignores events with an invalid createdAt and never throws on odd input', () => {
    expect(() => groupByScan([null, 1, 'x', { type: 'SCAN_STARTED', createdAt: 'not a date' }])).not.toThrow();
    expect(groupByScan([{ type: 'SCAN_STARTED', createdAt: 'nope' }, { type: 'SCAN_COMPLETED', createdAt: t(1) }]).length).toBe(1);
  });
});

describe('describeEvent provider events', () => {
  it('labels the three provider events with known provider names and safe details', () => {
    expect(describeEvent({ type: 'PROVIDER_COMPLETED', payload: { provider: 'xposedornot', findings: 3, ms: 120 } })).toEqual(jasmine.objectContaining({ icon: '✓', label: 'Source checked: XposedOrNot', detail: '3 finding(s)' }));
    expect(describeEvent({ type: 'PROVIDER_FAILED', payload: { provider: 'spiderfoot', reason: 'SpiderFoot unreachable' } })).toEqual(jasmine.objectContaining({ icon: '✕', label: 'Source failed: SpiderFoot', detail: 'SpiderFoot unreachable' }));
    expect(describeEvent({ type: 'PROVIDER_SKIPPED', payload: { provider: 'maigret', reason: 'not available' } })).toEqual(jasmine.objectContaining({ label: 'Source skipped: Maigret', detail: 'not available' }));
    expect(describeEvent({ type: 'PROVIDER_FAILED', payload: { provider: '<img src=x>', reason: 'x'.repeat(300) } })).toEqual(jasmine.objectContaining({ label: 'Source failed: unknown source' }));
    expect(describeEvent({ type: 'PROVIDER_FAILED', payload: { provider: 'spiderfoot', reason: 'x'.repeat(300) } }).detail.length).toBeLessThanOrEqual(80);
  });
});
