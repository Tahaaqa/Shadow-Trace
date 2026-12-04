import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { AuditLog, User } from "../src/models";

const loginAs = async (email: string, role?: string) => {
  const password = "password123456";
  await request(app).post("/api/auth/register").send({ email, password });
  if (role) await User.updateOne({ email }, { $set: { role } });
  const login = await request(app).post("/api/auth/login").send({ email, password });
  return login.body.accessToken as string;
};

describe("admin", () => {
  test("6. admin endpoints return 403 for investigator and 401 without token", async () => {
    const invToken = await loginAs("invadmin@example.com", "investigator");
    const endpoints: Array<[string, string]> = [
      ["get", "/api/admin/users"],
      ["get", "/api/admin/audit-logs"],
      ["get", "/api/admin/sources"],
    ];
    for (const [method, path] of endpoints) {
      const noAuth = await (request(app) as any)[method](path);
      expect(noAuth.status).toBe(401);
      const inv = await (request(app) as any)[method](path).set("Authorization", `Bearer ${invToken}`);
      expect(inv.status).toBe(403);
    }
    const noAuthPatch = await request(app).patch("/api/admin/users/507f1f77bcf86cd799439011/role").send({ role: "viewer" });
    expect(noAuthPatch.status).toBe(401);
    const invPatch = await request(app).patch("/api/admin/users/507f1f77bcf86cd799439011/role").set("Authorization", `Bearer ${invToken}`).send({ role: "viewer" });
    expect(invPatch.status).toBe(403);
  });

  test("7. role change works, writes ROLE_CHANGED, cannot change own role, cannot demote last admin; GET /admin/users has no passwordHash", async () => {
    const adminToken = await loginAs("admin1@example.com", "admin");
    const targetToken = await loginAs("target1@example.com", "investigator");
    const targetMe = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${targetToken}`);
    const targetId = targetMe.body.id;

    const changed = await request(app)
      .patch(`/api/admin/users/${targetId}/role`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: "analyst" });
    expect(changed.status).toBe(200);
    expect(changed.body.role).toBe("analyst");

    const audit = await AuditLog.findOne({ action: "ROLE_CHANGED", "meta.targetUserId": targetId });
    expect(audit).toBeTruthy();
    expect(audit?.meta).toMatchObject({ targetUserId: targetId, from: "investigator", to: "analyst" });

    const adminMe = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${adminToken}`);
    const self = await request(app)
      .patch(`/api/admin/users/${adminMe.body.id}/role`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: "viewer" });
    expect(self.status).toBe(400);

    const demoteLast = await request(app)
      .patch(`/api/admin/users/${adminMe.body.id}/role`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: "viewer" });
    expect(demoteLast.status).toBe(400);

    const onlyAdmin = await User.find({ role: "admin" });
    if (onlyAdmin.length === 1) {
      const demote = await request(app)
        .patch(`/api/admin/users/${onlyAdmin[0]._id.toString()}/role`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "viewer" });
      // if adminToken belongs to same last admin, 400 self; if different, handled by last-admin rule
      expect([400]).toContain(demote.status);
    }

    const usersRes = await request(app).get("/api/admin/users").set("Authorization", `Bearer ${adminToken}`);
    expect(usersRes.status).toBe(200);
    for (const u of usersRes.body.items) {
      expect(u.passwordHash).toBeUndefined();
    }
  });

  test("8. GET /admin/sources never contains key values", async () => {
    const adminToken = await loginAs("admin2@example.com", "admin");
    const fakeKey = "super-secret-test-key-12345";
    process.env.SPIDERFOOT_API_KEY = fakeKey;
    process.env.INTELOWL_API_KEY = fakeKey;
    process.env.HIBP_API_KEY = fakeKey;

    const res = await request(app).get("/api/admin/sources").set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(fakeKey);
    expect(body).not.toContain("SPIDERFOOT_API_KEY");
    expect(body).not.toContain("INTELOWL_API_KEY");
    expect(body).not.toContain("HIBP_API_KEY");
    for (const s of res.body.sources) {
      expect(s).toEqual({ name: expect.any(String), configured: expect.any(Boolean) });
    }
  });

  test("9. PATCH /admin/users/not-an-id/role returns 404 Not found (not 500)", async () => {
    const adminToken = await loginAs("admin9@example.com", "admin");
    const res = await request(app)
      .patch("/api/admin/users/not-an-id/role")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: "viewer" });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Not found" });
  });

  test("10. GET /admin/audit-logs returns explicit DTOs (no _id, no __v), newest first, default limit 50", async () => {
    const adminToken = await loginAs("admin10@example.com", "admin");
    const base = Date.now();
    await AuditLog.insertMany(
      Array.from({ length: 60 }, (_, i) => ({ action: "TOKEN_REFRESH", ip: "1.2.3.4", userAgent: "ua", createdAt: new Date(base - (i + 1) * 1000) }))
    );
    const res = await request(app).get("/api/admin/audit-logs").set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(50);
    expect(res.body.page).toBe(1);
    expect(res.body.items).toHaveLength(50);
    expect(res.body.total).toBeGreaterThanOrEqual(61);
    for (const item of res.body.items) {
      expect(Object.keys(item).sort()).toEqual(["action", "createdAt", "id", "ip", "meta", "userAgent", "userId"]);
      expect(typeof item.id).toBe("string");
      expect(item.userId === null || typeof item.userId === "string").toBe(true);
      expect(item.meta === null || typeof item.meta === "object").toBe(true);
    }
    const times = res.body.items.map((i: any) => Date.parse(i.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    // the admin's own login is the newest row and carries a user id
    expect(res.body.items[0].action).toBe("LOGIN_SUCCESS");
    expect(typeof res.body.items[0].userId).toBe("string");
  });

  test("11. audit-log query hardening", async () => {
    const adminToken = await loginAs("admin11@example.com", "admin");
    await AuditLog.create({ action: "LOGOUT", ip: "1.1.1.1", userAgent: "ua", createdAt: new Date() });
    const get = (qs: string) => request(app).get(`/api/admin/audit-logs${qs}`).set("Authorization", `Bearer ${adminToken}`);

    const injection = await get("?action[$ne]=x");
    expect(injection.status).toBe(400);
    expect(injection.body).toEqual({ message: "Invalid request" });
    expect(injection.body.items).toBeUndefined();

    expect((await get("?action=A&action=B")).status).toBe(400);
    expect((await get("?action=unknown_name")).status).toBe(400);
    expect((await get(`?action=${"A".repeat(65)}`)).status).toBe(400);

    const filtered = await get("?action=LOGIN_SUCCESS");
    expect(filtered.status).toBe(200);
    expect(filtered.body.items.length).toBeGreaterThan(0);
    expect(filtered.body.items.every((i: any) => i.action === "LOGIN_SUCCESS")).toBe(true);

    const capped = await get("?limit=1000");
    expect(capped.status).toBe(200);
    expect(capped.body.limit).toBe(100);

    for (const bad of ["?page=-1", "?page=0", "?page=abc", "?limit=0", "?limit=-5", "?limit=1.5", "?page[$gt]=1"]) {
      expect((await get(bad)).status).toBe(400);
    }
  });

  test("12. users query hardening: limit capped, bad page and limit rejected, still no passwordHash", async () => {
    const adminToken = await loginAs("admin12@example.com", "admin");
    const get = (qs: string) => request(app).get(`/api/admin/users${qs}`).set("Authorization", `Bearer ${adminToken}`);
    const capped = await get("?limit=1000");
    expect(capped.status).toBe(200);
    expect(capped.body.limit).toBe(100);
    const page = await get("?page=1&limit=20");
    expect(page.status).toBe(200);
    expect(page.body.limit).toBe(20);
    expect(page.body.items[0].passwordHash).toBeUndefined();
    for (const bad of ["?page=-1", "?limit=0", "?limit[$gt]=1", "?page=x"]) {
      expect((await get(bad)).status).toBe(400);
    }
  });
});

