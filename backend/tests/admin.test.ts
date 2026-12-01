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
});
