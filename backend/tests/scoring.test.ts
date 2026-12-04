import { computeScore, hasScoreChanged } from "../src/services/scoring/score";
import { generateRecommendations } from "../src/services/scoring/recommendations";
import { getBand } from "../src/services/scoring/scoring.config";

describe("scoring", () => {
  test("1. empty graph gives 0 and Low; hand-built fixture exact expected numbers (2 decimals)", () => {
    const empty = computeScore({ findings: [], entities: [], edges: [], seedEntityId: null, now: new Date("2026-01-01T00:00:00Z") });
    expect(empty.value).toBe(0);
    expect(empty.band).toBe("Low");

    // Hand-built fixture (all confidences 1 except noted)
    // seed email e1
    // entities: e1 seed email, e2 username linked by edge 0.8, e3 profile, e4 domain
    // edges: e1-e2 0.8, e2-e3 0.7
    // findings: f1 breach high conf1, f2 exposure medium conf0.8 on profile, f3 infrastructure low conf0.6 on domain
    // now = 2026-01-01, f1 discovered 2026-01-01 => age 0 decay 1 => recency 100
    // breach: w1=0.75*1=0.75 -> value 75
    // linkability: identity non-seed e2,e3,e4; edgeMax e2=0.8,e3=0.7,e4=0; terms min(1,0.8)+min(1,0.7)+min(1,0)=1.5; 100*(1-exp(-0.15*1.5))=20.1478
    // sensitivity: max(breach 0.9*1, exposure 0.5*0.8=0.4, infra 0.2*0.6=0.12)*100=90
    // visibility: profile+domain conf sum 2.0 / 6 = 0.3333 => 33.3333
    // recency: max age0 => 100
    // weighted: 75*0.35=26.25 + 20.1478*0.25=5.03695 + 90*0.2=18 + 33.3333*0.1=3.33333 + 100*0.1=10 = 62.62028 => 63 High
    const now = new Date("2026-01-01T00:00:00.000Z");
    const result = computeScore({
      seedEntityId: "e1",
      now,
      entities: [
        { _id: "e1", type: "email", value: "a@example.com", confidence: 1 },
        { _id: "e2", type: "username", value: "u", confidence: 1 },
        { _id: "e3", type: "profile", value: "https://profiles.example.com/u", confidence: 1 },
        { _id: "e4", type: "domain", value: "example.com", confidence: 1 },
      ],
      edges: [
        { _id: "ed1", fromEntityId: "e1", toEntityId: "e2", relationship: "USES_EMAIL", confidence: 0.8 },
        { _id: "ed2", fromEntityId: "e2", toEntityId: "e3", relationship: "HAS_PROFILE", confidence: 0.7 },
      ],
      findings: [
        { _id: "f1", entityId: "e1", category: "breach", severity: "high", title: "b", source: "s1", confidence: 1, discoveredAt: "2026-01-01T00:00:00.000Z" },
        { _id: "f2", entityId: "e3", category: "exposure", severity: "medium", title: "e", source: "s2", confidence: 0.8, discoveredAt: "2026-01-01T00:00:00.000Z" },
        { _id: "f3", entityId: "e4", category: "infrastructure", severity: "low", title: "i", source: "s3", confidence: 0.6, discoveredAt: "2026-01-01T00:00:00.000Z" },
      ],
    });
    expect(result.value).toBe(63);
    expect(result.band).toBe("High");
    expect(result.components.find((c) => c.key === "breach")!.value).toBeCloseTo(75, 2);
    expect(result.components.find((c) => c.key === "linkability")!.value).toBeCloseTo(20.147836, 2);
    expect(result.components.find((c) => c.key === "sensitivity")!.value).toBeCloseTo(90, 2);
    expect(result.components.find((c) => c.key === "visibility")!.value).toBeCloseTo(33.333333, 2);
    expect(result.components.find((c) => c.key === "recency")!.value).toBeCloseTo(100, 2);
  });

  test("2. band boundaries", () => {
    expect(getBand(24)).toBe("Low");
    expect(getBand(25)).toBe("Moderate");
    expect(getBand(49)).toBe("Moderate");
    expect(getBand(50)).toBe("High");
    expect(getBand(74)).toBe("High");
    expect(getBand(75)).toBe("Critical");
  });

  test("3. every component clamped 0-100 and final 0-100", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const result = computeScore({
      seedEntityId: "s",
      now,
      entities: Array.from({ length: 20 }).map((_, i) => ({ _id: `p${i}`, type: "profile", value: `https://profiles.example.com/${i}`, confidence: 1 })),
      edges: Array.from({ length: 20 }).map((_, i) => ({ fromEntityId: "s", toEntityId: `p${i}`, confidence: 1 })),
      findings: [
        { _id: "b1", category: "breach", severity: "critical", confidence: 1, source: "a", discoveredAt: now, title: "b" },
        { _id: "b2", category: "breach", severity: "critical", confidence: 1, source: "b", discoveredAt: now, title: "b2" },
      ],
    });
    for (const c of result.components) {
      expect(c.value).toBeGreaterThanOrEqual(0);
      expect(c.value).toBeLessThanOrEqual(100);
    }
    expect(result.value).toBeGreaterThanOrEqual(0);
    expect(result.value).toBeLessThanOrEqual(100);
  });

  test("3b. regression: fixed fixture score and five component values unchanged by recommendation patch", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const result = computeScore({
      seedEntityId: "e1",
      now,
      entities: [
        { _id: "e1", type: "email", value: "a@example.com", confidence: 1 },
        { _id: "e2", type: "username", value: "u", confidence: 1 },
        { _id: "e3", type: "profile", value: "https://profiles.example.com/u", confidence: 1 },
        { _id: "e4", type: "domain", value: "example.com", confidence: 1 },
      ],
      edges: [
        { _id: "ed1", fromEntityId: "e1", toEntityId: "e2", relationship: "USES_EMAIL", confidence: 0.8 },
        { _id: "ed2", fromEntityId: "e2", toEntityId: "e3", relationship: "HAS_PROFILE", confidence: 0.7 },
      ],
      findings: [
        { _id: "f1", entityId: "e1", category: "breach", severity: "high", title: "b", source: "s1", confidence: 1, discoveredAt: "2026-01-01T00:00:00.000Z" },
        { _id: "f2", entityId: "e3", category: "exposure", severity: "medium", title: "e", source: "s2", confidence: 0.8, discoveredAt: "2026-01-01T00:00:00.000Z" },
        { _id: "f3", entityId: "e4", category: "infrastructure", severity: "low", title: "i", source: "s3", confidence: 0.6, discoveredAt: "2026-01-01T00:00:00.000Z" },
      ],
    });
    expect(result.value).toBe(63);
    expect(result.components.map((c) => [c.key, Number(c.value.toFixed(6))])).toEqual([
      ["breach", 75],
      ["linkability", 20.148378],
      ["sensitivity", 90],
      ["visibility", 33.333333],
      ["recency", 100],
    ]);
  });

  test("4. monotonic: adding critical breach never lowers; lowering confidence never raises", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const base = computeScore({ now, seedEntityId: "s", entities: [{ _id: "s", type: "email", value: "a@example.com", confidence: 1 }], edges: [], findings: [{ _id: "f1", category: "exposure", severity: "low", confidence: 0.5, source: "s1", discoveredAt: now, title: "t" }] });
    const withBreach = computeScore({ now, seedEntityId: "s", entities: [{ _id: "s", type: "email", value: "a@example.com", confidence: 1 }], edges: [], findings: [{ _id: "f1", category: "exposure", severity: "low", confidence: 0.5, source: "s1", discoveredAt: now, title: "t" }, { _id: "f2", category: "breach", severity: "critical", confidence: 1, source: "s2", discoveredAt: now, title: "b" }] });
    expect(withBreach.value).toBeGreaterThanOrEqual(base.value);

    const hi = computeScore({ now, seedEntityId: "s", entities: [{ _id: "s", type: "email", value: "a@example.com", confidence: 1 }], edges: [], findings: [{ _id: "f1", category: "breach", severity: "high", confidence: 0.9, source: "s1", discoveredAt: now, title: "b" }] });
    const lo = computeScore({ now, seedEntityId: "s", entities: [{ _id: "s", type: "email", value: "a@example.com", confidence: 1 }], edges: [], findings: [{ _id: "f1", category: "breach", severity: "high", confidence: 0.2, source: "s1", discoveredAt: now, title: "b" }] });
    expect(lo.value).toBeLessThanOrEqual(hi.value);
  });

  test("5. attribution sums and weighted sum equals unrounded score", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const r = computeScore({
      now, seedEntityId: "s",
      entities: [{ _id: "s", type: "email", value: "a@example.com", confidence: 1 }, { _id: "u", type: "username", value: "u", confidence: 0.9 }, { _id: "p", type: "profile", value: "https://profiles.example.com/u", confidence: 0.8 }],
      edges: [{ fromEntityId: "s", toEntityId: "u", confidence: 0.7 }],
      findings: [{ _id: "f1", category: "breach", severity: "high", confidence: 1, source: "s1", discoveredAt: now, title: "b" }, { _id: "f2", category: "exposure", severity: "medium", confidence: 0.6, source: "s2", discoveredAt: now, title: "e" }],
    });
    let weightedSum = 0;
    for (const c of r.components) {
      const contribSum = c.contributions.reduce((s, x) => s + x.points, 0);
      expect(Math.abs(contribSum - c.weighted)).toBeLessThanOrEqual(1e-6);
      weightedSum += c.weighted;
    }
    expect(Math.abs(weightedSum - r.components.reduce((s, c) => s + c.value * c.weight, 0))).toBeLessThanOrEqual(1e-6);
  });

  test("6. recency with injected now: 0 days=100, 90 days=50, future treated as age 0", () => {
    const now = new Date("2026-04-01T00:00:00Z");
    const r0 = computeScore({ now, seedEntityId: "s", entities: [], edges: [], findings: [{ _id: "f1", category: "exposure", severity: "low", confidence: 1, source: "s1", discoveredAt: "2026-04-01T00:00:00Z", title: "t" }] });
    expect(r0.components.find((c) => c.key === "recency")!.value).toBeCloseTo(100, 5);
    const r90 = computeScore({ now, seedEntityId: "s", entities: [], edges: [], findings: [{ _id: "f1", category: "exposure", severity: "low", confidence: 1, source: "s1", discoveredAt: "2026-01-01T00:00:00Z", title: "t" }] });
    expect(r90.components.find((c) => c.key === "recency")!.value).toBeCloseTo(50, 2);
    const future = computeScore({ now, seedEntityId: "s", entities: [], edges: [], findings: [{ _id: "f1", category: "exposure", severity: "low", confidence: 1, source: "s1", discoveredAt: "2026-05-01T00:00:00Z", title: "t" }] });
    expect(future.components.find((c) => c.key === "recency")!.value).toBeCloseTo(100, 5);
  });

  test("7. deterministic and source has no Date.now/Math.random", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.resolve(__dirname, "../src/services/scoring/score.ts"), "utf8");
    expect(src).not.toMatch(/Date\.now\(/);
    expect(src).not.toMatch(/Math\.random\(/);
    const input = { now: new Date("2026-01-01T00:00:00Z"), seedEntityId: "s", entities: [{ _id: "s", type: "email", value: "a", confidence: 1 }], edges: [], findings: [{ _id: "f1", category: "breach", severity: "high", confidence: 0.8, source: "x", discoveredAt: "2026-01-01T00:00:00Z", title: "t" }] };
    expect(computeScore(input)).toEqual(computeScore(input));
  });

  test("4b. malformed input hygiene: finite and within range", () => {
    const r = computeScore({
      now: new Date("2026-01-01T00:00:00Z"),
      seedEntityId: "missing",
      entities: [{ _id: "e1", type: "profile", value: "p", confidence: undefined }, { _id: "e2", type: "domain", value: "d", confidence: NaN }, { _id: "e3", type: "username", value: "u", confidence: 5 }, { _id: "e4", type: "email", value: "e", confidence: -1 }],
      edges: [{ fromEntityId: "e1", toEntityId: "e2", confidence: NaN }],
      findings: [{ _id: "f1", category: "unknown", severity: "weird", confidence: NaN, source: "s1", discoveredAt: "bad-date", title: "t" }, { _id: "f2", category: "breach", severity: "unknown", confidence: 5, source: "s2", discoveredAt: "2026-01-01T00:00:00Z", title: "t2" }],
    });
    const nums: number[] = [r.value, r.confidence.value, ...r.components.flatMap((c) => [c.value, c.weighted, ...c.contributions.map((x) => x.points)])];
    for (const n of nums) {
      expect(Number.isFinite(n)).toBe(true);
    }
    expect(r.value).toBeGreaterThanOrEqual(0);
    expect(r.value).toBeLessThanOrEqual(100);
    for (const c of r.components) { expect(c.value).toBeGreaterThanOrEqual(0); expect(c.value).toBeLessThanOrEqual(100); }
  });

  test("B1. hasScoreChanged: no previous true; tiny float/recency-seconds false; >=0.2 true", () => {
    const base = computeScore({ now: new Date("2026-01-01T00:00:00Z"), seedEntityId: "s", entities: [], edges: [], findings: [{ _id: "f1", category: "breach", severity: "high", confidence: 1, source: "s1", discoveredAt: "2026-01-01T00:00:00Z", title: "t" }] });
    expect(hasScoreChanged(null, base)).toBe(true);
    const prevPayload = { to: base.value, components: Object.fromEntries(base.components.map((c) => [c.key, c.value])) };
    expect(hasScoreChanged(prevPayload, base)).toBe(false);
    const tiny = { ...base, components: base.components.map((c) => c.key === "recency" ? { ...c, value: c.value - 0.04 } : c) };
    expect(hasScoreChanged(prevPayload, { ...base, components: tiny.components as any })).toBe(false);
    const changed = { ...base, components: base.components.map((c) => c.key === "recency" ? { ...c, value: c.value - 0.2 } : c) };
    expect(hasScoreChanged(prevPayload, { ...base, components: changed.components as any })).toBe(true);
  });

  test("8. recommendations: refs exist, high-severity breach gives high, capped 20, stable unique, grouped by ruleId", () => {
    const findings = Array.from({ length: 25 }).map((_, i) => ({ _id: `f${i}`, entityId: `e${i}`, category: "breach", severity: i === 0 ? "critical" : "low", confidence: 1, source: "s1", title: "b", sourceUrl: "https://example.com/x" }));
    const entities = findings.map((f) => ({ _id: f.entityId, type: "email", value: `u${f.entityId}@example.com`, confidence: 1 }));
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: "e0" });
    expect(recs.length).toBeLessThanOrEqual(20);
    expect(new Set(recs.map((r) => r.id)).size).toBe(recs.length);
    expect(new Set(recs.map((r) => r.ruleId)).size).toBe(recs.length);
    for (const r of recs) expect(r.id).toBe(r.ruleId);
    expect(recs.some((r) => r.priority === "high")).toBe(true);
    const findingIds = new Set(findings.map((f) => f._id));
    const entityIds = new Set(entities.map((e) => e._id));
    for (const r of recs) {
      for (const id of r.findingIds) expect(findingIds.has(id)).toBe(true);
      for (const id of r.entityIds) expect(entityIds.has(id)).toBe(true);
      expect(r.affectedCount).toBe(r.findingIds.length + r.entityIds.length);
    }
    const recs2 = generateRecommendations({ findings, entities, edges: [], seedEntityId: "e0" });
    expect(recs2.map((r) => r.id)).toEqual(recs.map((r) => r.id));
  });
});
