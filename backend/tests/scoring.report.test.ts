import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { env } from "../src/config/env";
import { Edge, Entity, Event, Finding, Investigation } from "../src/models";
import { seedAll } from "../src/scripts/seed";
import { computeScore } from "../src/services/scoring/score";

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

  test("11. report endpoint shape, ownership 404, malformed 404, no forbidden fields, bad sourceUrl null", async () => {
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

    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/rawReference/);
    expect(body).not.toMatch(/\"metadata\"/);
    expect(body).not.toMatch(/ownerId/);
    expect(body).not.toMatch(/passwordHash/);
    expect(res.body.findings.some((f: any) => f.sourceUrl === null)).toBe(true);

    expect((await request(app).get(`/api/investigations/${inv._id}/report`).set("Authorization", `Bearer ${other}`)).status).toBe(404);
    expect((await request(app).get(`/api/investigations/not-an-id/report`).set("Authorization", `Bearer ${token}`)).status).toBe(404);
  });

  test("12. seed SCORE_CHANGED to equals computeScore of seeded data", async () => {
    process.env.SEED_ADMIN_PASSWORD = "SeedAdminPassword123!";
    process.env.SEED_INVESTIGATOR_PASSWORD = "SeedInvestigator123!";
    await seedAll();
    const inv = await Investigation.findOne({ label: "Synthetic demo", inputValue: "synthetic.user@example.com" }).lean();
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
    // Seed a non-breach finding manually and then run a scan that upserts same keys? easier: spy provider to return controlled findings.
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
