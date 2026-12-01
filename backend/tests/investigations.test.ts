import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { Edge, Entity, Event, Finding, Investigation, Scan, User } from "../src/models";

const auth = async (email: string) => {
  const { loginRes } = await registerAndLogin(email);
  return loginRes.body.accessToken as string;
};

describe("investigations", () => {
  test("1. consent false or missing gives 400; consent true creates investigation", async () => {
    const token = await auth("inv1@example.com");

    const missing = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Test", inputType: "email", inputValue: "a@example.com" });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe("You must confirm you own or are authorized to assess this target");

    const falseConsent = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Test", inputType: "email", inputValue: "a@example.com", consent: false });
    expect(falseConsent.status).toBe(400);
    expect(falseConsent.body.message).toBe("You must confirm you own or are authorized to assess this target");

    const ok = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Test", inputType: "email", inputValue: "a@example.com", consent: true });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe("created");
  });

  test("2. ownerId, status and createdAt in body are ignored", async () => {
    const token = await auth("inv2@example.com");
    const other = await User.create({ email: "other@example.com", passwordHash: "x", role: "investigator", mfaEnabled: false, createdAt: new Date(), lastLoginAt: new Date() });
    const res = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({
        label: "Test",
        inputType: "email",
        inputValue: "b@example.com",
        consent: true,
        ownerId: other._id.toString(),
        status: "completed",
        createdAt: "2000-01-01T00:00:00.000Z",
      });
    expect(res.status).toBe(201);
    expect(res.body.ownerId.toString()).not.toBe(other._id.toString());
    expect(res.body.status).toBe("created");
    expect(res.body.createdAt).not.toBe("2000-01-01T00:00:00.000Z");
  });

  test("3. ownership isolation: user B gets 404 on user A GET and DELETE", async () => {
    const tokenA = await auth("a3@example.com");
    const tokenB = await auth("b3@example.com");
    const created = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ label: "A inv", inputType: "email", inputValue: "a3t@example.com", consent: true });
    const id = created.body._id;

    const getRes = await request(app).get(`/api/investigations/${id}`).set("Authorization", `Bearer ${tokenB}`);
    expect(getRes.status).toBe(404);
    const delRes = await request(app).delete(`/api/investigations/${id}`).set("Authorization", `Bearer ${tokenB}`);
    expect(delRes.status).toBe(404);
  });

  test("4. delete cascades children", async () => {
    const token = await auth("inv4@example.com");
    const created = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Cascade", inputType: "email", inputValue: "c@example.com", consent: true });
    const invId = created.body._id;
    const now = new Date();
    const entity = await Entity.create({ investigationId: invId, type: "email", value: "c@example.com", normalizedValue: "c@example.com", confidence: 1, firstSeenAt: now, lastSeenAt: now, metadata: {} });
    const entity2 = await Entity.create({ investigationId: invId, type: "domain", value: "example.com", normalizedValue: "example.com", confidence: 1, firstSeenAt: now, lastSeenAt: now, metadata: {} });
    await Edge.create({ investigationId: invId, fromEntityId: entity._id, toEntityId: entity2._id, relationship: "USES_EMAIL", confidence: 1, evidenceIds: [], firstSeenAt: now });
    await Finding.create({ investigationId: invId, entityId: entity._id, category: "breach", severity: "high", title: "t", source: "hibp", sourceUrl: "https://example.com", confidence: 1, discoveredAt: now, rawReference: "r" });
    await Event.create({ investigationId: invId, type: "ENTITY_DISCOVERED", payload: {}, createdAt: now });
    await Scan.create({ investigationId: invId, provider: "spiderfoot", externalScanId: "x", status: "running", startedAt: now, finishedAt: null, error: null });

    const del = await request(app).delete(`/api/investigations/${invId}`).set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(204);

    expect(await Entity.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Edge.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Finding.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Event.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Scan.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Investigation.findById(invId)).toBeNull();
  });

  test("5. domain deny-list: localhost, 192.168.1.5 and example.gov are rejected", async () => {
    const token = await auth("inv5@example.com");
    for (const domain of ["localhost", "192.168.1.5", "example.gov"]) {
      const res = await request(app)
        .post("/api/investigations")
        .set("Authorization", `Bearer ${token}`)
        .send({ label: "Bad", inputType: "domain", inputValue: domain, consent: true });
      expect(res.status).toBe(400);
    }
  });

  test("6. domain \"2130706433\" is rejected with 400; \"example.gouv.fr\" is rejected with 400", async () => {
    const token = await auth("inv6@example.com");
    for (const domain of ["2130706433", "example.gouv.fr"]) {
      const res = await request(app)
        .post("/api/investigations")
        .set("Authorization", `Bearer ${token}`)
        .send({ label: "Bad", inputType: "domain", inputValue: domain, consent: true });
      expect(res.status).toBe(400);
    }
  });

  test("7. the 51st investigation for one user returns 409", async () => {
    const token = await auth("inv7@example.com");
    for (let i = 0; i < 50; i++) {
      const res = await request(app)
        .post("/api/investigations")
        .set("Authorization", `Bearer ${token}`)
        .send({ label: `Inv ${i}`, inputType: "email", inputValue: `u${i}@example.com`, consent: true });
      expect(res.status).toBe(201);
    }
    const res51 = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Inv 51", inputType: "email", inputValue: "u51@example.com", consent: true });
    expect(res51.status).toBe(409);
  }, 30000);

  test("8. creating then deleting an investigation leaves zero orphan children for its id", async () => {
    const token = await auth("inv8@example.com");
    const created = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Orphans", inputType: "email", inputValue: "orphans@example.com", consent: true });
    expect(created.status).toBe(201);
    const invId = created.body._id;
    const now = new Date();
    const e1 = await Entity.create({ investigationId: invId, type: "email", value: "orphans@example.com", normalizedValue: "orphans@example.com", confidence: 1, firstSeenAt: now, lastSeenAt: now, metadata: { synthetic: true } });
    const e2 = await Entity.create({ investigationId: invId, type: "domain", value: "example.com", normalizedValue: "example.com", confidence: 1, firstSeenAt: now, lastSeenAt: now, metadata: { synthetic: true } });
    await Edge.create({ investigationId: invId, fromEntityId: e1._id, toEntityId: e2._id, relationship: "USES_EMAIL", confidence: 1, evidenceIds: [], firstSeenAt: now });
    await Finding.create({ investigationId: invId, entityId: e1._id, category: "breach", severity: "low", title: "t", source: "hibp", sourceUrl: "https://example.com", confidence: 1, discoveredAt: now, rawReference: "r" });
    await Event.create({ investigationId: invId, type: "SCAN_STARTED", payload: {}, createdAt: now });
    await Scan.create({ investigationId: invId, provider: "spiderfoot", externalScanId: "x", status: "done", startedAt: now, finishedAt: now, error: null });

    const del = await request(app).delete(`/api/investigations/${invId}`).set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(204);
    expect(await Entity.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Edge.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Finding.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Event.countDocuments({ investigationId: invId })).toBe(0);
    expect(await Scan.countDocuments({ investigationId: invId })).toBe(0);
  });

  test("9. consent error response contains exactly the required message", async () => {
    const token = await auth("inv9@example.com");
    const res = await request(app)
      .post("/api/investigations")
      .set("Authorization", `Bearer ${token}`)
      .send({ label: "Test", inputType: "email", inputValue: "x@example.com", consent: false });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("You must confirm you own or are authorized to assess this target");
  });

  test("10. GET and DELETE /api/investigations/not-an-objectid return 404, not 400 or 500", async () => {
    const token = await auth("inv10@example.com");
    const getRes = await request(app).get("/api/investigations/not-an-objectid").set("Authorization", `Bearer ${token}`);
    expect(getRes.status).toBe(404);
    const delRes = await request(app).delete("/api/investigations/not-an-objectid").set("Authorization", `Bearer ${token}`);
    expect(delRes.status).toBe(404);
  });
});
