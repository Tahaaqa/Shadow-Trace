import { AUDIT_ACTIONS, formatMeta, shortId } from './audit.utils';

describe('AUDIT_ACTIONS', () => {
  it('has the 12 backend names, no duplicates, each matching ^[A-Z_]+$', () => {
    expect(AUDIT_ACTIONS.length).toBe(12);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const a of AUDIT_ACTIONS) expect(a).toMatch(/^[A-Z_]+$/);
  });
});

describe('formatMeta', () => {
  it('keeps string, number and boolean values as text', () => {
    expect(formatMeta({ investigationId: 'abc', count: 3, ok: false })).toEqual([
      { key: 'investigationId', value: 'abc' },
      { key: 'count', value: '3' },
      { key: 'ok', value: 'false' },
    ]);
  });

  it('a "<script>" string stays plain text (no HTML, no escaping tricks)', () => {
    expect(formatMeta({ to: '<script>alert(1)</script>' })).toEqual([{ key: 'to', value: '<script>alert(1)</script>' }]);
  });

  it('truncates very long values and keys to 80 characters', () => {
    const out = formatMeta({ ['k'.repeat(200)]: 'v'.repeat(10000) });
    expect(out.length).toBe(1);
    expect(out[0].key.length).toBe(80);
    expect(out[0].value.length).toBe(80);
  });

  it('skips nested objects, arrays, null, undefined, functions and non-finite numbers', () => {
    const out = formatMeta({ nested: { a: { b: 1 } }, arr: [1, 2], nul: null, und: undefined, fn: () => 1, nan: NaN, inf: Infinity, keep: 'yes' });
    expect(out).toEqual([{ key: 'keep', value: 'yes' }]);
    expect(JSON.stringify(out)).not.toContain('[object');
  });

  it('returns at most 6 keys', () => {
    const meta: Record<string, number> = {};
    for (let i = 0; i < 20; i++) meta[`k${i}`] = i;
    expect(formatMeta(meta).length).toBe(6);
  });

  it('null and non-object meta give no entries and never throw', () => {
    for (const m of [null, undefined, 'a string', 42, true, [1, 2], () => 1, Symbol('s')]) {
      expect(() => formatMeta(m)).not.toThrow();
      expect(formatMeta(m)).toEqual([]);
    }
  });

  it('never throws on hostile objects', () => {
    const bomb = { get x() { throw new Error('boom'); } };
    const proxy = new Proxy({}, { ownKeys: () => { throw new Error('nope'); } });
    expect(() => formatMeta(bomb)).not.toThrow();
    expect(() => formatMeta(proxy)).not.toThrow();
    expect(formatMeta(proxy)).toEqual([]);
  });
});

describe('shortId', () => {
  it('shortens long ids and handles missing ones', () => {
    expect(shortId('507f1f77bcf86cd799439011')).toBe('507f1f…9011');
    expect(shortId('short')).toBe('short');
    expect(shortId(null)).toBe('n/a');
    expect(shortId(12)).toBe('n/a');
  });
});
