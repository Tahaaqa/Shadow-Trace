import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { Edge, Entity, Finding, Investigation } from "../src/models";
import { normalizeValue, upsertEdge, upsertEntity } from "../src/services/graph.service";

const auth = async (email: string) => {
  const { loginRes } = await registerAndLogin(email);
  return loginRes.body.accessToken as string;
};

const createOwnedInvestigation = async (token: string, inputValue = "owner@example.com") => {
  const res = await request(app)
    .post("/api/investigations")
    .set("Authorization", `Bearer ${token}`)
    .send({ label: "Graph test", inputType: "email", inputValue, consent: true });
  expect(res.status).toBe(201);
  return res.body;
};

describe("graph engine and graph API", () => {
  test("1. normalizeValue cases: email/username/domain lowercase, domain trailing dot, URL fragment and trailing slash", () => {
    expect(normalizeValue("email", " USER@Example.COM ")).toBe("user@example.com");
    expect(normalizeValue("username", " UserName ")).toBe("username");
    expect(normalizeValue("domain", "Example.COM. ")).toBe("example.com");
    expect(normalizeValue("profile", "HTTPS://Profiles.Example.com/User/#frag")).toBe("https://profiles.example.com/User");
    expect(normalizeValue("profile", "https://profiles.example.com/user/")).toBe("https://profiles.example.com/user");
  });

  test("2. upsertEntity twice with different casing gives ONE entity; confidence keeps the max; lastSeenAt updates", async () => {
    const token = await auth("g2@example.com");
    const inv = await createOwnedInvestigation(token, "g2-seed@example.com");
    const invId = inv._id.toString();

    const e1 = await upsertEntity(invId, { type: "username", value: "Shadow_User", confidence: 0.5, metadata: { synthetic: true } });
    const firstSeen = e1.firstSeenAt.toISOString();
    const firstLast = e1.lastSeenAt.getTime();

    await new Promise((r) => setTimeout(r, 5));
    const e2 = await upsertEntity(invId, { type: "username", value: "shadow_user", confidence: 0.9, metadata: { synthetic: true } });

    expect(e2._id.toString()).toBe(e1._id.toString());
    expect(e2.confidence).toBe(0.9);
    expect(e2.firstSeenAt.toISOString()).toBe(firstSeen);
    expect(e2.lastSeenAt.getTime()).toBeGreaterThanOrEqual(firstLast);
    expect(await Entity.countDocuments({ investigationId: invId, type: "username", normalizedValue: "shadow_user" })).toBe(1);
  });

  test("3. 20 parallel upsertEntity calls with the same value give exactly ONE entity and no thrown error", async () => {
    const token = await auth("g3@example.com");
    const inv = await createOwnedInvestigation(token, "g3-seed@example.com");
    const invId = inv._id.toString();

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        upsertEntity(invId, { type: "domain", value: "Example.COM", confidence: 0.7, metadata: { synthetic: true } })
      )
    );
    const ids = new Set(results.map((r) => r._id.toString()));
    expect(ids.size).toBe(1);
    expect(await Entity.countDocuments({ investigationId: invId, type: "domain", normalizedValue: "example.com" })).toBe(1);
  });

  test("4. upsertEdge twice with different evidence gives ONE edge with both evidenceIds and the max confidence; a self-edge is rejected", async () => {
    const token = await auth("g4@example.com");
    const inv = await createOwnedInvestigation(token, "g4-seed@example.com");
    const invId = inv._id.toString();
    const a = await upsertEntity(invId, { type: "email", value: "a@g4.com", confidence: 1, metadata: { synthetic: true } });
    const b = await upsertEntity(invId, { type: "domain", value: "g4.com", confidence: 1, metadata: { synthetic: true } });
    const f1 = await Finding.create({ investigationId: invId, entityId: a._id, category: "exposure", severity: "low", title: "t1", source: "s", sourceUrl: "https://example.com/1", confidence: 0.5, discoveredAt: new Date(), rawReference: "r1" });
    const f2 = await Finding.create({ investigationId: invId, entityId: a._id, category: "exposure", severity: "low", title: "t2", source: "s", sourceUrl: "https://example.com/2", confidence: 0.5, discoveredAt: new Date(), rawReference: "r2" });

    const edge1 = await upsertEdge(invId, a._id.toString(), b._id.toString(), "OWNS_DOMAIN", { confidence: 0.4, evidenceId: f1._id.toString() });
    const edge2 = await upsertEdge(invId, a._id.toString(), b._id.toString(), "OWNS_DOMAIN", { confidence: 0.9, evidenceId: f2._id.toString() });
    expect(edge2._id.toString()).toBe(edge1._id.toString());
    expect(edge2.confidence).toBe(0.9);
    expect(edge2.evidenceIds.map((id: any) => id.toString()).sort()).toEqual([f1._id.toString(), f2._id.toString()].sort());
    expect(await Edge.countDocuments({ investigationId: invId, fromEntityId: a._id, toEntityId: b._id, relationship: "OWNS_DOMAIN" })).toBe(1);

    await expect(upsertEdge(invId, a._id.toString(), a._id.toString(), "SELF", { confidence: 1 })).rejects.toThrow();
  });

  test("5. GET /graph without focus returns the seed node and only first-degree neighbors; with focus returns that node's neighbors only", async () => {
    const token = await auth("g5@example.com");
    const inv = await createOwnedInvestigation(token, "seed@g5.com");
    const invId = inv._id.toString();
    const seed = await upsertEntity(invId, { type: "email", value: "seed@g5.com", confidence: 1, metadata: { synthetic: true } });
    const n1 = await upsertEntity(invId, { type: "username", value: "neighbor1", confidence: 0.9, metadata: { synthetic: true } });
    const n2 = await upsertEntity(invId, { type: "domain", value: "neighbor2.com", confidence: 0.8, metadata: { synthetic: true } });
    const far = await upsertEntity(invId, { type: "profile", value: "https://example.com/far", confidence: 0.7, metadata: { synthetic: true } });
    await upsertEdge(invId, seed._id.toString(), n1._id.toString(), "USES_EMAIL", { confidence: 0.9 });
    await upsertEdge(invId, seed._id.toString(), n2._id.toString(), "OWNS_DOMAIN", { confidence: 0.8 });
    await upsertEdge(invId, n1._id.toString(), far._id.toString(), "HAS_PROFILE", { confidence: 0.7 });

    const noFocus = await request(app).get(`/api/investigations/${invId}/graph`).set("Authorization", `Bearer ${token}`);
    expect(noFocus.status).toBe(200);
    const noFocusIds = noFocus.body.nodes.map((n: any) => n.id);
    expect(noFocusIds).toContain(seed._id.toString());
    expect(noFocusIds).toContain(n1._id.toString());
    expect(noFocusIds).toContain(n2._id.toString());
    expect(noFocusIds).not.toContain(far._id.toString());

    const withFocus = await request(app).get(`/api/investigations/${invId}/graph?focus=${n1._id.toString()}`).set("Authorization", `Bearer ${token}`);
    expect(withFocus.status).toBe(200);
    const focusIds = withFocus.body.nodes.map((n: any) => n.id);
    expect(focusIds).toContain(n1._id.toString());
    expect(focusIds).toContain(seed._id.toString());
    expect(focusIds).toContain(far._id.toString());
    expect(focusIds).not.toContain(n2._id.toString());
  });

  test("6. cross-tenant: user B gets 404 on user A's /graph, on /entities/:id, and on A's entity id used inside B's own investigation", async () => {
    const tokenA = await auth("g6a@example.com");
    const tokenB = await auth("g6b@example.com");
    const invA = await createOwnedInvestigation(tokenA, "a@g6.com");
    const invAId = invA._id.toString();
    const entityA = await upsertEntity(invAId, { type: "email", value: "a@g6.com", confidence: 1, metadata: { synthetic: true } });

    const invB = await createOwnedInvestigation(tokenB, "b@g6.com");

    const g = await request(app).get(`/api/investigations/${invAId}/graph`).set("Authorization", `Bearer ${tokenB}`);
    expect(g.status).toBe(404);
    const e = await request(app).get(`/api/investigations/${invAId}/entities/${entityA._id.toString()}`).set("Authorization", `Bearer ${tokenB}`);
    expect(e.status).toBe(404);
    const cross = await request(app).get(`/api/investigations/${invB._id}/entities/${entityA._id.toString()}`).set("Authorization", `Bearer ${tokenB}`);
    expect(cross.status).toBe(404);
  });

  test("7. malformed ids return 404, never 400 or 500", async () => {
    const token = await auth("g7@example.com");
    const inv = await createOwnedInvestigation(token, "g7@example.com");
    const invId = inv._id.toString();
    await upsertEntity(invId, { type: "email", value: "g7@example.com", confidence: 1, metadata: { synthetic: true } });

    const badInvGraph = await request(app).get("/api/investigations/not-an-objectid/graph").set("Authorization", `Bearer ${token}`);
    expect(badInvGraph.status).toBe(404);
    const badFocus = await request(app).get(`/api/investigations/${invId}/graph?focus=not-an-objectid`).set("Authorization", `Bearer ${token}`);
    expect(badFocus.status).toBe(404);
    const badEntity = await request(app).get(`/api/investigations/${invId}/entities/not-an-objectid`).set("Authorization", `Bearer ${token}`);
    expect(badEntity.status).toBe(404);
  });

  test("8. no response contains the strings metadata, rawReference, ownerId or passwordHash", async () => {
    const token = await auth("g8@example.com");
    const inv = await createOwnedInvestigation(token, "g8@example.com");
    const invId = inv._id.toString();
    const seed = await upsertEntity(invId, { type: "email", value: "g8@example.com", confidence: 1, metadata: { synthetic: true, secret: "x" } });
    const other = await upsertEntity(invId, { type: "domain", value: "g8.com", confidence: 0.8, metadata: { synthetic: true } });
    const f = await Finding.create({ investigationId: invId, entityId: seed._id, category: "exposure", severity: "low", title: "t", source: "s", sourceUrl: "https://example.com", confidence: 0.5, discoveredAt: new Date(), rawReference: "secret-ref" });
    await upsertEdge(invId, seed._id.toString(), other._id.toString(), "OWNS_DOMAIN", { confidence: 0.8, evidenceId: f._id.toString() });

    const graphRes = await request(app).get(`/api/investigations/${invId}/graph`).set("Authorization", `Bearer ${token}`);
    const entityRes = await request(app).get(`/api/investigations/${invId}/entities/${seed._id.toString()}`).set("Authorization", `Bearer ${token}`);
    for (const body of [graphRes.body, entityRes.body]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain("metadata");
      expect(text).not.toContain("rawReference");
      expect(text).not.toContain("ownerId");
      expect(text).not.toContain("passwordHash");
    }
  });

  test("9. a node with a breach finding has warning:true; a normal node has warning:false", async () => {
    const token = await auth("g9@example.com");
    const inv = await createOwnedInvestigation(token, "g9@example.com");
    const invId = inv._id.toString();
    const seed = await upsertEntity(invId, { type: "email", value: "g9@example.com", confidence: 1, metadata: { synthetic: true } });
    const normal = await upsertEntity(invId, { type: "domain", value: "safe.example", confidence: 0.8, metadata: { synthetic: true } });
    await upsertEdge(invId, seed._id.toString(), normal._id.toString(), "OWNS_DOMAIN", { confidence: 0.8 });
    await Finding.create({ investigationId: invId, entityId: seed._id, category: "breach", severity: "high", title: "breach", source: "hibp", sourceUrl: "https://example.com", confidence: 1, discoveredAt: new Date(), rawReference: "r" });

    const res = await request(app).get(`/api/investigations/${invId}/graph`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const seedNode = res.body.nodes.find((n: any) => n.id === seed._id.toString());
    const normalNode = res.body.nodes.find((n: any) => n.id === normal._id.toString());
    expect(seedNode.warning).toBe(true);
    expect(normalNode.warning).toBe(false);
  });

  test("10. the 200-node cap sets truncated:true (create 205 neighbors directly in the test)", async () => {
    const token = await auth("g10@example.com");
    const inv = await createOwnedInvestigation(token, "g10@example.com");
    const invId = inv._id.toString();
    const seed = await upsertEntity(invId, { type: "email", value: "g10@example.com", confidence: 1, metadata: { synthetic: true } });
    const now = new Date();
    const neighbors = Array.from({ length: 205 }, (_, i) => ({
      investigationId: inv._id,
      type: "username",
      value: `user${i}`,
      normalizedValue: `user${i}`,
      confidence: i / 205,
      firstSeenAt: now,
      lastSeenAt: now,
      metadata: { synthetic: true },
    }));
    const inserted = await Entity.insertMany(neighbors);
    await Edge.insertMany(inserted.map((n: any, i: number) => ({
      investigationId: inv._id,
      fromEntityId: seed._id,
      toEntityId: n._id,
      relationship: "USES_EMAIL",
      confidence: i / 205,
      evidenceIds: [],
      firstSeenAt: now,
    })));

    const res = await request(app).get(`/api/investigations/${invId}/graph`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.truncated).toBe(true);
    expect(res.body.nodes.length).toBeLessThanOrEqual(201); // seed + 200 neighbors
  }, 30000);

  test("extra: upsertEntity with confidence 1.5 throws error", async () => {
    const token = await auth("g11@example.com");
    const inv = await createOwnedInvestigation(token, "g11@example.com");
    await expect(upsertEntity(inv._id.toString(), { type: "domain", value: "bad.example", confidence: 1.5, metadata: {} })).rejects.toThrow();
  });
});
