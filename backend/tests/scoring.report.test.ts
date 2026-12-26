import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { env } from "../src/config/env";
import { Edge, Entity, Event, Finding, Investigation } from "../src/models";
import { computeScore } from "../src/services/scoring/score";
import { generateRecommendations } from "../src/services/scoring/recommendations";
import { recommendationHashInput, hashRecommendationState } from "../src/services/scan.service";

const waitForScan = async (token: string, scanId: string, timeoutMs = 5000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(app).get(`/api/scans/${scanId}`).set("Authorization", `Bearer ${token}`);
    if (res.status === 200 && ["completed", "failed"].includes(res.body.status)) return res.body;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("scan did not finish in time");
};

const createInvestigation = async (token: string, inputValue = "synthetic.user@example.com") => {
  const res = await request(app).post("/api/investigations").set("Authorization", `Bearer ${token}`).send({ label: "Scan test", inputType: "email", inputValue, consent: true });
  expect(res.status).toBe(201);
  return res.body;
};
const auth = async (email: string) => (await registerAndLogin(email)).loginRes.body.accessToken as string;

describe("report and scan scoring integration", () => {
  const origDelay = env.syntheticScanDelayMs;
  const origTimeout = env.scanTimeoutMs;
  beforeEach(() => { env.syntheticScanDelayMs = 0; env.scanTimeoutMs = 30000; });
  afterEach(() => { env.syntheticScanDelayMs = origDelay; env.scanTimeoutMs = origTimeout; jest.restoreAllMocks(); });

  test("9. scan 1 records SCORE_CHANGED from null and RECOMMENDATION_GENERATED before SCAN_COMPLETED; scan 2 changes; scan 3 identical no increase", async () => {
    const token = await auth("r9@example.com");
    const inv = await createInvestigation(token, "same@example.com");
    const s1 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s1.body.scanId);
    const e1 = await Event.find({ investigationId: inv._id, type: { $in: ["SCORE_CHANGED", "RECOMMENDATION_GENERATED", "SCAN_COMPLETED"] } }).sort({ createdAt: 1, _id: 1 }).lean();
    const sc1 = e1.filter((e) => e.type === "SCORE_CHANGED");
    const rc1 = e1.filter((e) => e.type === "RECOMMENDATION_GENERATED");
    expect(sc1.length).toBe(1);
    expect(rc1.length).toBe(1);
    expect(sc1[0].payload.from).toBeNull();
    const completedIdx = e1.findIndex((e) => e.type === "SCAN_COMPLETED");
    const scoreIdx = e1.findIndex((e) => e.type === "SCORE_CHANGED");
    const recIdx = e1.findIndex((e) => e.type === "RECOMMENDATION_GENERATED");
    expect(scoreIdx).toBeLessThan(completedIdx);
    expect(recIdx).toBeLessThan(completedIdx);

    const s2 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s2.body.scanId);
    const sc2 = await Event.find({ investigationId: inv._id, type: "SCORE_CHANGED" }).sort({ createdAt: 1, _id: 1 }).lean();
    const rc2Count = await Event.countDocuments({ investigationId: inv._id, type: "RECOMMENDATION_GENERATED" });
    expect(sc2.length).toBe(2);
    expect(sc2[1].payload.from).toBe(sc2[0].payload.to);

    const s3 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s3.body.scanId);
    const sc3 = await Event.countDocuments({ investigationId: inv._id, type: "SCORE_CHANGED" });
    const rc3 = await Event.countDocuments({ investigationId: inv._id, type: "RECOMMENDATION_GENERATED" });
    expect(sc3).toBe(sc2.length);
    expect(rc3).toBe(rc2Count);
  });

  test("10. failed and timed-out scans record neither SCORE_CHANGED nor RECOMMENDATION_GENERATED", async () => {
    const token = await auth("r10@example.com");
    const inv = await createInvestigation(token, "fail@example.com");
    const { SyntheticProvider } = await import("../src/providers/synthetic.provider");
    jest.spyOn(SyntheticProvider.prototype, "run").mockRejectedValueOnce(new Error("boom"));
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start.body.scanId);
    expect(await Event.countDocuments({ investigationId: inv._id, type: "SCORE_CHANGED" })).toBe(0);
    expect(await Event.countDocuments({ investigationId: inv._id, type: "RECOMMENDATION_GENERATED" })).toBe(0);

    jest.restoreAllMocks();
    env.scanTimeoutMs = 50;
    const originalRun = SyntheticProvider.prototype.run;
    jest.spyOn(SyntheticProvider.prototype, "run").mockImplementation(async function (this: any, ctx: any) {
      await new Promise((r) => setTimeout(r, 150));
      if (ctx.signal.aborted) return originalRun.call(this, { ...ctx, signal: new AbortController().signal });
      return originalRun.call(this, ctx);
    });
    const start2 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start2.body.scanId);
    expect(await Event.countDocuments({ investigationId: inv._id, type: "SCORE_CHANGED" })).toBe(0);
    expect(await Event.countDocuments({ investigationId: inv._id, type: "RECOMMENDATION_GENERATED" })).toBe(0);
  });

  test("11. report endpoint shape, ownership 404, malformed 404, no forbidden fields, bad sourceUrl null, recommendations grouped", async () => {
    const token = await auth("r11@example.com");
    const other = await auth("r11b@example.com");
    const inv = await createInvestigation(token, "report@example.com");
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start.body.scanId);
    await Finding.updateOne({ investigationId: inv._id, source: "synthetic-scan" }, { $set: { sourceUrl: "javascript:alert(1)" } });

    const res = await request(app).get(`/api/investigations/${inv._id}/report`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.score).toBeDefined();
    expect(res.body.score.components).toHaveLength(5);
    const sum = res.body.score.components.reduce((s: number, c: any) => s + c.value * c.weight, 0);
    expect(Math.abs(sum - res.body.score.components.reduce((s: number, c: any) => s + c.weighted, 0))).toBeLessThanOrEqual(1e-6);
    expect(res.body.disclaimer).toMatch(/Estimated, probabilistic/);
    expect(res.body.mode).toBe("synthetic");

    for (const r of res.body.recommendations) {
      expect(r.id).toBe(r.ruleId);
      expect(typeof r.affectedCount).toBe("number");
      expect(r.affectedCount).toBe(r.findingIds.length + r.entityIds.length);
    }
    expect(new Set(res.body.recommendations.map((r: any) => r.title)).size).toBe(res.body.recommendations.length);
    expect(new Set(res.body.recommendations.map((r: any) => r.ruleId)).size).toBe(res.body.recommendations.length);

    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/rawReference/);
    expect(body).not.toMatch(/\"metadata\"/);
    expect(body).not.toMatch(/ownerId/);
    expect(body).not.toMatch(/passwordHash/);
    expect(res.body.findings.some((f: any) => f.sourceUrl === null)).toBe(true);

    expect((await request(app).get(`/api/investigations/${inv._id}/report`).set("Authorization", `Bearer ${other}`)).status).toBe(404);
    expect((await request(app).get(`/api/investigations/not-an-id/report`).set("Authorization", `Bearer ${token}`)).status).toBe(404);
  });

  test("12. after a scan, SCORE_CHANGED to equals computeScore of the stored data", async () => {
    const token = await auth("r12@example.com");
    const created = await createInvestigation(token, "score12@example.com");
    const s = await request(app).post(`/api/investigations/${created._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s.body.scanId);
    const inv = await Investigation.findById(created._id).lean();
    expect(inv).toBeTruthy();
    const [findings, entities, edges] = await Promise.all([
      Finding.find({ investigationId: inv!._id }).sort({ discoveredAt: -1, _id: -1 }).limit(500).lean(),
      Entity.find({ investigationId: inv!._id }).sort({ confidence: -1, _id: 1 }).limit(1000).lean(),
      Edge.find({ investigationId: inv!._id }).sort({ confidence: -1, _id: 1 }).limit(3000).lean(),
    ]);
    const seed = entities.find((e: any) => e.type === inv!.inputType && e.normalizedValue === inv!.inputValue);
    const score = computeScore({ findings, entities, edges, seedEntityId: seed?._id?.toString() ?? null, now: new Date() });
    const ev = await Event.findOne({ investigationId: inv!._id, type: "SCORE_CHANGED" }).sort({ createdAt: -1, _id: -1 }).lean();
    expect(ev).toBeTruthy();
    expect(ev!.payload.from).toBeNull();
    expect(ev!.payload.to).toBe(score.value);
  });

  test("B. provider deterministic and contains at least one breach and one non-breach finding", async () => {
    const { SyntheticProvider } = await import("../src/providers/synthetic.provider");
    const p = new SyntheticProvider();
    const ctx = { investigationId: "i1", inputType: "email" as const, inputValue: "a@example.com", scanNumber: 1, signal: new AbortController().signal };
    const a = await p.run(ctx);
    const b = await p.run(ctx);
    expect(a).toEqual(b);
    expect(a.findings.some((f) => f.category === "breach")).toBe(true);
    expect(a.findings.some((f) => f.category !== "breach")).toBe(true);
  });

  test("C. BREACH_FOUND only for newly created breach finding; new exposure records none; new breach records exactly one", async () => {
    const token = await auth("rc@example.com");
    const inv = await createInvestigation(token, "breach-event@example.com");
    const invId = inv._id;
    const { SyntheticProvider } = await import("../src/providers/synthetic.provider");
    jest.spyOn(SyntheticProvider.prototype, "run").mockResolvedValueOnce({
      entities: [{ type: "email", value: "breach-event@example.com", confidence: 1 }, { type: "profile", value: "https://profiles.example.com/x", confidence: 0.8 }],
      edges: [],
      findings: [{ entityRef: "profile:https://profiles.example.com/x", category: "exposure", severity: "low", title: "exp", confidence: 0.8, key: "exp1", sourceUrl: "https://profiles.example.com/x" }],
    });
    const s1 = await request(app).post(`/api/investigations/${invId}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s1.body.scanId);
    expect(await Event.countDocuments({ investigationId: invId, type: "BREACH_FOUND" })).toBe(0);

    jest.restoreAllMocks();
    jest.spyOn(SyntheticProvider.prototype, "run").mockResolvedValueOnce({
      entities: [{ type: "email", value: "breach-event@example.com", confidence: 1 }, { type: "profile", value: "https://profiles.example.com/x", confidence: 0.8 }, { type: "breach", value: "SyntheticBreach-x", confidence: 0.9 }],
      edges: [],
      findings: [
        { entityRef: "profile:https://profiles.example.com/x", category: "exposure", severity: "low", title: "exp", confidence: 0.8, key: "exp1", sourceUrl: "https://profiles.example.com/x" },
        { entityRef: "breach:SyntheticBreach-x", category: "breach", severity: "high", title: "b", confidence: 0.9, key: "b1", sourceUrl: "https://breaches.example.com/x" },
      ],
    });
    const s2 = await request(app).post(`/api/investigations/${invId}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s2.body.scanId);
    expect(await Event.countDocuments({ investigationId: invId, type: "BREACH_FOUND", "payload.key": "b1" })).toBe(1);
    expect(await Event.countDocuments({ investigationId: invId, type: "BREACH_FOUND", "payload.key": "exp1" })).toBe(0);
  });
});

describe("recommendation grouping and hash", () => {
  test("1. no two recommendations share a ruleId or a title", () => {
    const findings = [
      { _id: "f1", entityId: "e1", category: "breach", severity: "critical", confidence: 1, source: "s1", title: "b1", sourceUrl: "https://a.example.com" },
      { _id: "f2", entityId: "e1", category: "breach", severity: "high", confidence: 1, source: "s2", title: "b2", sourceUrl: "https://b.example.com" },
      { _id: "f3", entityId: "p1", category: "exposure", severity: "medium", confidence: 0.8, source: "s3", title: "p1", sourceUrl: "https://p.example.com" },
    ];
    const entities = [{ _id: "e1", type: "email", value: "a@example.com", confidence: 1 }, { _id: "p1", type: "profile", value: "https://p.example.com/u", confidence: 1 }];
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: "e1" });
    expect(new Set(recs.map((r) => r.ruleId)).size).toBe(recs.length);
    expect(new Set(recs.map((r) => r.title)).size).toBe(recs.length);
  });

  test("2. two breach findings give ONE credential-reset recommendation containing both findingIds", () => {
    const findings = [
      { _id: "f1", entityId: "e1", category: "breach", severity: "high", confidence: 1, source: "s1", title: "b1" },
      { _id: "f2", entityId: "e1", category: "breach", severity: "critical", confidence: 1, source: "s2", title: "b2" },
    ];
    const entities = [{ _id: "e1", type: "email", value: "a@example.com", confidence: 1 }];
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: "e1" });
    const reset = recs.filter((r) => r.ruleId === "breach-credential-reset");
    expect(reset).toHaveLength(1);
    expect(reset[0].findingIds).toEqual(["f1", "f2"]);
    expect(reset[0].title).toBe("Reset breached credentials and enable MFA");
    expect(reset[0].title).not.toContain("b1");
    expect(reset[0].title).not.toContain("b2");
  });

  test("3. grouped priority is highest among grouped items", () => {
    const findings = [
      { _id: "f1", entityId: "p1", category: "exposure", severity: "low", confidence: 0.5, source: "s1", title: "p1" },
      { _id: "f2", entityId: "p2", category: "exposure", severity: "high", confidence: 0.8, source: "s2", title: "p2" },
    ];
    const entities = [{ _id: "p1", type: "profile", value: "https://profiles.example.com/1", confidence: 1 }, { _id: "p2", type: "profile", value: "https://profiles.example.com/2", confidence: 1 }];
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: null });
    const p = recs.find((r) => r.ruleId === "exposure-profile-privacy");
    expect(p?.priority).toBe("medium");
  });

  test("4. findingIds and entityIds sorted, unique, exist in investigation", () => {
    const findings = [
      { _id: "f2", entityId: "e2", category: "breach", severity: "high", confidence: 1, source: "s1", title: "b2" },
      { _id: "f1", entityId: "e1", category: "breach", severity: "high", confidence: 1, source: "s2", title: "b1" },
      { _id: "f1", entityId: "e1", category: "breach", severity: "high", confidence: 1, source: "s2", title: "dup" },
    ];
    const entities = [{ _id: "e2", type: "email", value: "b@example.com", confidence: 1 }, { _id: "e1", type: "email", value: "a@example.com", confidence: 1 }];
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: "e1" });
    const validF = new Set(["f1", "f2"]);
    const validE = new Set(["e1", "e2"]);
    for (const r of recs) {
      expect(r.findingIds).toEqual([...r.findingIds].sort());
      expect(r.entityIds).toEqual([...r.entityIds].sort());
      expect(new Set(r.findingIds).size).toBe(r.findingIds.length);
      expect(new Set(r.entityIds).size).toBe(r.entityIds.length);
      for (const id of r.findingIds) expect(validF.has(id)).toBe(true);
      for (const id of r.entityIds) expect(validE.has(id)).toBe(true);
      expect(r.affectedCount).toBe(r.findingIds.length + r.entityIds.length);
    }
  });

  test("5. host names: at most 3 listed then and N more; javascript/malformed never produce host", () => {
    const findings = [
      { _id: "f1", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "https://z.example.com/a" },
      { _id: "f2", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "https://a.example.com/a" },
      { _id: "f3", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "https://m.example.com/a" },
      { _id: "f4", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "https://b.example.com/a" },
      { _id: "f5", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "javascript:alert(1)" },
      { _id: "f6", entityId: "p1", category: "exposure", severity: "low", confidence: 1, source: "s", title: "t", sourceUrl: "not a url" },
    ];
    const entities = [{ _id: "p1", type: "profile", value: "https://profiles.example.com/u", confidence: 1 }];
    const recs = generateRecommendations({ findings, entities, edges: [], seedEntityId: null });
    const r = recs.find((x) => x.ruleId === "exposure-profile-privacy")!;
    expect(r.description).toContain("a.example.com, b.example.com, m.example.com, and 1 more");
    expect(r.description).not.toContain("javascript");
    expect(r.description).not.toContain("not a url");
  });

  test("hash binding: sorted ruleId:priority:affectedCount; priority rise and extra affected finding change hash; identical input same", () => {
    const base = [{ ruleId: "r1", priority: "medium", affectedCount: 1 }];
    const prioRise = [{ ruleId: "r1", priority: "high", affectedCount: 1 }];
    const moreAffected = [{ ruleId: "r1", priority: "medium", affectedCount: 2 }];
    expect(hashRecommendationState(base)).not.toBe(hashRecommendationState(prioRise));
    expect(hashRecommendationState(base)).not.toBe(hashRecommendationState(moreAffected));
    expect(hashRecommendationState(base)).toBe(hashRecommendationState([{ ...base[0] }]));
    expect(recommendationHashInput(base)).toEqual(["r1:medium:1"]);
    expect(recommendationHashInput([
      { ruleId: "b", priority: "low", affectedCount: 10 },
      { ruleId: "a", priority: "high", affectedCount: 2 },
    ])).toEqual(["a:high:2", "b:low:10"]);
  });
});
