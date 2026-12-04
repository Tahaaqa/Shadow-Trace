import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { app, registerAndLogin, makeAccessToken } from "./helpers";
import { env } from "../src/config/env";
import { Entity, Event, Finding, Investigation, Scan, Session, User } from "../src/models";
import { seedAll } from "../src/scripts/seed";
import { SyntheticProvider } from "../src/providers/synthetic.provider";
import { recoverInterruptedScans } from "../src/services/scan.service";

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
  const res = await request(app)
    .post("/api/investigations")
    .set("Authorization", `Bearer ${token}`)
    .send({
      label: "Scan test",
      inputType: "email",
      inputValue,
      consent: true,
    });
  expect(res.status).toBe(201);
  return res.body;
};

const auth = async (email: string) => {
  const { loginRes } = await registerAndLogin(email);
  return loginRes.body.accessToken as string;
};

const authAsRole = async (email: string, role: string) => {
  const now = new Date();
  const user = await User.create({ email, passwordHash: "x", role, mfaEnabled: false, createdAt: now, lastLoginAt: now });
  const session = await Session.create({
    userId: user._id,
    currentJti: "test-jti",
    usedJtis: [],
    revoked: false,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return makeAccessToken({ sub: user._id.toString(), role, sessionId: session._id.toString() });
};

describe("scan pipeline", () => {
  const originalDelay = env.syntheticScanDelayMs;
  const originalTimeout = env.scanTimeoutMs;
  const originalLimit = env.scanDailyLimit;

  beforeEach(() => {
    env.syntheticScanDelayMs = 0;
    env.scanTimeoutMs = 30000;
    env.scanDailyLimit = 20;
  });

  afterEach(() => {
    env.syntheticScanDelayMs = originalDelay;
    env.scanTimeoutMs = originalTimeout;
    env.scanDailyLimit = originalLimit;
    jest.restoreAllMocks();
  });

  it("1. POST /scan returns 202 {scanId,status} and background completes scan+investigation with SCAN_STARTED/SCAN_COMPLETED", async () => {
    const token = await auth("scan1@example.com");
    const inv = await createInvestigation(token);
    const res = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(202);
    expect(res.body.status).toBe("running");
    expect(typeof res.body.scanId).toBe("string");

    const scan = await waitForScan(token, res.body.scanId);
    expect(scan.status).toBe("completed");
    const invRes = await request(app).get(`/api/investigations/${inv._id}`).set("Authorization", `Bearer ${token}`);
    expect(invRes.body.status).toBe("completed");
    const events = await Event.find({ investigationId: inv._id, type: { $in: ["SCAN_STARTED", "SCAN_COMPLETED"] } }).lean();
    expect(events.some((e) => e.type === "SCAN_STARTED")).toBe(true);
    expect(events.some((e) => e.type === "SCAN_COMPLETED")).toBe(true);
  });

  it("2. running investigation rejects second scan with 409", async () => {
    const token = await auth("scan2@example.com");
    const inv = await createInvestigation(token);
    env.syntheticScanDelayMs = 100;
    const first = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(first.status).toBe(202);
    const second = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(second.status).toBe(409);
    expect(second.body.scanId || second.body.message).toBeTruthy();
    await waitForScan(token, first.body.scanId);
  });

  it("3. daily cap rejects with 429 before lock and investigation is not left running", async () => {
    const token = await auth("scan3@example.com");
    const inv = await createInvestigation(token);
    env.scanDailyLimit = -1;
    const res = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(429);
    const invRes = await request(app).get(`/api/investigations/${inv._id}`).set("Authorization", `Bearer ${token}`);
    expect(invRes.body.status).not.toBe("running");
  });

  it("4. synthetic provider result has 8-12 entities, valid edges, 2-4 findings, example domains, no real-person fields", async () => {
    const token = await auth("scan4@example.com");
    const inv = await createInvestigation(token, "person@example.com");
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start.body.scanId);
    const entities = await Entity.find({ investigationId: inv._id }).lean();
    const findings = await Finding.find({ investigationId: inv._id, source: "synthetic-scan" }).lean();
    expect(entities.length).toBeGreaterThanOrEqual(8);
    expect(entities.length).toBeLessThanOrEqual(12);
    expect(findings.length).toBeGreaterThanOrEqual(2);
    expect(findings.length).toBeLessThanOrEqual(4);
    const allowed = ["email", "username", "domain", "ip", "profile", "breach"];
    for (const e of entities) {
      expect(allowed).toContain(e.type);
      const v = String(e.value);
      expect(v).not.toMatch(/facebook\.com|twitter\.com|linkedin\.com/i);
    }
    for (const f of findings) {
      if (f.sourceUrl) expect(f.sourceUrl).toMatch(/example\.com|example\.org|example\.net/);
    }
  });

  it("5. same input twice is idempotent for entities; second scan adds only expected new synthetic-scan entities", async () => {
    const token = await auth("scan5@example.com");
    const inv = await createInvestigation(token, "same@example.com");
    const s1 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s1.body.scanId);
    const count1 = await Entity.countDocuments({ investigationId: inv._id });
    const s2 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(s2.status).toBe(202);
    await waitForScan(token, s2.body.scanId);
    const count2 = await Entity.countDocuments({ investigationId: inv._id });
    expect(count2).toBeGreaterThanOrEqual(count1);
    expect(count2 - count1).toBeLessThanOrEqual(1);
    const findings = await Finding.find({ investigationId: inv._id, source: "synthetic-scan" }).lean();
    const keys = findings.map((f) => f.rawReference);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("6. timeline returns events in order and caps limit to 100", async () => {
    const token = await auth("scan6@example.com");
    const inv = await createInvestigation(token, "timeline@example.com");
    const s1 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s1.body.scanId);
    const res = await request(app).get(`/api/investigations/${inv._id}/timeline?limit=999&order=asc`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(100);
    expect(Array.isArray(res.body.items)).toBe(true);
    for (const item of res.body.items) {
      expect(item).toHaveProperty("id");
      expect(item).toHaveProperty("type");
      expect(item).toHaveProperty("payload");
      expect(item).toHaveProperty("createdAt");
      expect(item).not.toHaveProperty("investigationId");
    }
    const times = res.body.items.map((i: any) => new Date(i.createdAt).getTime());
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
  });

  it("7. ownership enforced on POST scan, GET scan, GET timeline", async () => {
    const owner = await auth("owner7@example.com");
    const other = await auth("other7@example.com");
    const inv = await createInvestigation(owner, "own@example.com");
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${owner}`);
    await waitForScan(owner, start.body.scanId);

    expect((await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${other}`)).status).toBe(404);
    expect((await request(app).get(`/api/scans/${start.body.scanId}`).set("Authorization", `Bearer ${other}`)).status).toBe(404);
    expect((await request(app).get(`/api/investigations/${inv._id}/timeline`).set("Authorization", `Bearer ${other}`)).status).toBe(404);
  });

  it("8. recovery marks stale running scan/investigation failed and adds SCAN_FAILED event", async () => {
    const token = await auth("scan8@example.com");
    const inv = await createInvestigation(token, "recover@example.com");
    const invId = new mongoose.Types.ObjectId(inv._id);
    const scan = await Scan.create({
      investigationId: invId,
      provider: "synthetic-scan",
      externalScanId: "stale-scan-1",
      status: "running",
      startedAt: new Date(),
      finishedAt: null,
      error: null,
    });
    await Investigation.updateOne({ _id: invId }, { $set: { status: "running" } });

    const recovered = await recoverInterruptedScans();
    expect(recovered).toBeGreaterThanOrEqual(1);
    const scanDoc = await Scan.findById(scan._id).lean();
    const invDoc = await Investigation.findById(invId).lean();
    expect(scanDoc?.status).toBe("failed");
    expect(invDoc?.status).toBe("failed");
    const ev = await Event.findOne({ investigationId: invId, type: "SCAN_FAILED" }).lean();
    expect(ev).toBeTruthy();
  });

  it("9. seed findings survive a scan (binding item 1)", async () => {
    process.env.SEED_ADMIN_PASSWORD = "SeedAdminPassword123!";
    process.env.SEED_INVESTIGATOR_PASSWORD = "SeedInvestigator123!";
    await seedAll();
    const token = await auth("seedscan@example.com");
    const myInv = await createInvestigation(token, "synthetic.user@example.com");
    await Finding.create({
      investigationId: myInv._id,
      entityId: (await Entity.create({ investigationId: myInv._id, type: "email", value: "synthetic.user@example.com", normalizedValue: "synthetic.user@example.com", confidence: 1, metadata: {}, firstSeenAt: new Date(), lastSeenAt: new Date() }))._id,
      category: "breach",
      severity: "high",
      title: "Seeded hibp",
      source: "hibp",
      sourceUrl: "https://example.com/seeded-hibp",
      confidence: 0.9,
      discoveredAt: new Date(),
      rawReference: "seed-hibp-1",
    });
    const before = await Finding.find({ investigationId: myInv._id, source: { $ne: "synthetic-scan" } }).lean();
    const start = await request(app).post(`/api/investigations/${myInv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start.body.scanId);
    const after = await Finding.find({ investigationId: myInv._id, source: { $ne: "synthetic-scan" } }).lean();
    expect(after.length).toBe(before.length);
  });

  it("10. late provider result after timeout writes nothing (binding item 4)", async () => {
    const token = await auth("scan10@example.com");
    const inv = await createInvestigation(token, "late@example.com");
    env.scanTimeoutMs = 50;
    env.syntheticScanDelayMs = 0;
    const originalRun = SyntheticProvider.prototype.run;
    jest.spyOn(SyntheticProvider.prototype, "run").mockImplementation(async function (this: any, ctx: any) {
      await new Promise((r) => setTimeout(r, 150));
      if (ctx.signal.aborted) {
        return originalRun.call(this, { ...ctx, signal: new AbortController().signal });
      }
      return originalRun.call(this, ctx);
    });

    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(start.status).toBe(202);
    await waitForScan(token, start.body.scanId);
    const scanDoc = await Scan.findById(start.body.scanId).lean();
    expect(scanDoc?.status).toBe("failed");
    const entities = await Entity.countDocuments({ investigationId: inv._id });
    expect(entities).toBe(0);
  });

  it("11. delete during running scan returns 409 (binding item 6)", async () => {
    const token = await auth("scan11@example.com");
    const inv = await createInvestigation(token, "delete-running@example.com");
    await Investigation.updateOne({ _id: inv._id }, { $set: { status: "running" } });
    const res = await request(app).delete(`/api/investigations/${inv._id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/running/i);
  });

  it("12. two simultaneous POST /scan calls: exactly one 202 and one 409, exactly one Scan document", async () => {
    const token = await auth("scan12@example.com");
    const inv = await createInvestigation(token, "simul@example.com");
    env.syntheticScanDelayMs = 100;
    const [r1, r2] = await Promise.all([
      request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`),
      request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([202, 409]);
    const scans = await Scan.find({ investigationId: inv._id }).lean();
    expect(scans.length).toBe(1);
    const ok = r1.status === 202 ? r1 : r2;
    await waitForScan(token, ok.body.scanId);
  });

  it("13. provider throw: scan failed, investigation failed, SCAN_FAILED recorded, no stack trace, new scan can start", async () => {
    const token = await auth("scan13@example.com");
    const inv = await createInvestigation(token, "throw@example.com");
    const spy = jest.spyOn(SyntheticProvider.prototype, "run").mockRejectedValueOnce(new Error("boom\n at secret.ts:1:1"));
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(start.status).toBe(202);
    const scan = await waitForScan(token, start.body.scanId);
    expect(scan.status).toBe("failed");
    expect(String(scan.error)).not.toMatch(/secret\.ts| at /);
    const invRes = await request(app).get(`/api/investigations/${inv._id}`).set("Authorization", `Bearer ${token}`);
    expect(invRes.body.status).toBe("failed");
    const failEvent = await Event.findOne({ investigationId: inv._id, type: "SCAN_FAILED" }).lean();
    expect(failEvent).toBeTruthy();

    spy.mockRestore();
    env.syntheticScanDelayMs = 0;
    const start2 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    expect(start2.status).toBe(202);
    const scan2 = await waitForScan(token, start2.body.scanId);
    expect(["completed", "failed"]).toContain(scan2.status);
    expect(scan2.status).toBe("completed");
  });

  it("14. viewer and analyst get 403 on POST /scan", async () => {
    const owner = await auth("owner14@example.com");
    const inv = await createInvestigation(owner, "rbac@example.com");
    const viewer = await authAsRole("viewer14@example.com", "viewer");
    const analyst = await authAsRole("analyst14@example.com", "analyst");
    const v = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${viewer}`);
    const a = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${analyst}`);
    expect(v.status).toBe(403);
    expect(a.status).toBe(403);
  });

  it("15. second scan emits FINDING_REMOVED and new ENTITY_DISCOVERED, and no ENTITY_DISCOVERED for existing entities", async () => {
    const token = await auth("scan15@example.com");
    const inv = await createInvestigation(token, "delta@example.com");
    const s1 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s1.body.scanId);
    const firstEntities = await Entity.find({ investigationId: inv._id }).select({ _id: 1 }).lean();
    const firstIds = new Set(firstEntities.map((e) => e._id.toString()));

    const s2 = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, s2.body.scanId);

    const events = await Event.find({ investigationId: inv._id, "payload.scanId": s2.body.scanId }).lean();
    expect(events.some((e) => e.type === "FINDING_REMOVED")).toBe(true);
    const newEntityEvents = events.filter((e) => e.type === "ENTITY_DISCOVERED");
    expect(newEntityEvents.length).toBeGreaterThanOrEqual(1);
    for (const e of newEntityEvents) {
      const id = String((e.payload as any)?.entityId || "");
      expect(firstIds.has(id)).toBe(false);
    }
  });

  it("16. timeline and scan responses never contain rawReference, metadata, ownerId, passwordHash, externalScanId", async () => {
    const token = await auth("scan16@example.com");
    const inv = await createInvestigation(token, "redact@example.com");
    const start = await request(app).post(`/api/investigations/${inv._id}/scan`).set("Authorization", `Bearer ${token}`);
    await waitForScan(token, start.body.scanId);
    const scanRes = await request(app).get(`/api/scans/${start.body.scanId}`).set("Authorization", `Bearer ${token}`);
    const timelineRes = await request(app).get(`/api/investigations/${inv._id}/timeline`).set("Authorization", `Bearer ${token}`);
    const body = JSON.stringify({ scan: scanRes.body, timeline: timelineRes.body });
    expect(body).not.toMatch(/rawReference/);
    expect(body).not.toMatch(/\"metadata\"/);
    expect(body).not.toMatch(/ownerId/);
    expect(body).not.toMatch(/passwordHash/);
    expect(body).not.toMatch(/externalScanId/);
  });
});
