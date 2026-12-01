import jwt from "jsonwebtoken";
import request from "supertest";
import { User } from "../src/models";
import { env } from "../src/config/env";
import { app, getRefreshCookie, makeAccessToken, registerAndLogin, roleTestApp } from "./helpers";

describe("auth", () => {
  test("1. register succeeds and response has no password field", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: "a@example.com", password: "password123456" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(String), email: "a@example.com", role: "investigator" });
    expect(res.body.password).toBeUndefined();
    expect(res.body.passwordHash).toBeUndefined();
  });

  test("2. register ignores role admin in body and creates investigator", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: "b@example.com", password: "password123456", role: "admin" });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe("investigator");
    const user = await User.findOne({ email: "b@example.com" });
    expect(user?.role).toBe("investigator");
  });

  test("3. login with wrong password and unknown email return same message", async () => {
    await request(app).post("/api/auth/register").send({ email: "c@example.com", password: "password123456" });
    const wrongPw = await request(app).post("/api/auth/login").send({ email: "c@example.com", password: "wrongpassword12" });
    const unknown = await request(app).post("/api/auth/login").send({ email: "nope@example.com", password: "wrongpassword12" });
    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPw.body.message).toBe("Invalid credentials");
    expect(unknown.body.message).toBe("Invalid credentials");
  });

  test("4. GET /me works with valid token and rejects none/tampered/expired/alg none", async () => {
    const { loginRes } = await registerAndLogin("d@example.com");
    const token = loginRes.body.accessToken as string;

    const ok = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ id: expect.any(String), email: "d@example.com", role: "investigator" });

    const none = await request(app).get("/api/auth/me");
    expect(none.status).toBe(401);

    const tampered = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}tampered`);
    expect(tampered.status).toBe(401);

    const expired = makeAccessToken({ sub: ok.body.id, role: "investigator", sessionId: "507f1f77bcf86cd799439011" }, env.jwtAccessSecret, { expiresIn: "-10s" });
    const expiredRes = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${expired}`);
    expect(expiredRes.status).toBe(401);

    const algNone = jwt.sign({ sub: ok.body.id, role: "investigator", sessionId: "507f1f77bcf86cd799439011", iss: "shadowtrace-api", aud: "shadowtrace-web" }, "", { algorithm: "none" as any });
    const algNoneRes = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${algNone}`);
    expect(algNoneRes.status).toBe(401);
  });

  test("5. refresh rotates token; old refresh triggers reuse detection, revokes session; new token also fails", async () => {
    const { agent, loginRes } = await registerAndLogin("e@example.com");
    const oldCookie = getRefreshCookie(loginRes);
    expect(oldCookie).toContain("HttpOnly");

    const refresh1 = await agent.post("/api/auth/refresh");
    expect(refresh1.status).toBe(200);
    expect(refresh1.body.accessToken).toEqual(expect.any(String));
    const newCookie = getRefreshCookie(refresh1);
    expect(newCookie).toBeDefined();
    expect(newCookie).not.toEqual(oldCookie);

    const oldToken = oldCookie!.split(";")[0].split("=")[1];
    const reuse = await request(app).post("/api/auth/refresh").set("Cookie", `refreshToken=${oldToken}`);
    expect(reuse.status).toBe(401);

    const newToken = newCookie!.split(";")[0].split("=")[1];
    const afterReuse = await request(app).post("/api/auth/refresh").set("Cookie", `refreshToken=${newToken}`);
    expect(afterReuse.status).toBe(401);
  });

  test("6. logout revokes session and access token no longer works on /me", async () => {
    const { agent, loginRes } = await registerAndLogin("f@example.com");
    const accessToken = loginRes.body.accessToken as string;

    const meBefore = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${accessToken}`);
    expect(meBefore.status).toBe(200);

    const logout = await agent.post("/api/auth/logout");
    expect(logout.status).toBe(204);

    const meAfter = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${accessToken}`);
    expect(meAfter.status).toBe(401);
  });

  test("7. role denial: investigator gets 403 on admin-only route", async () => {
    const { loginRes } = await registerAndLogin("g@example.com");
    const token = loginRes.body.accessToken as string;
    const res = await request(roleTestApp()).get("/admin-only").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  test("8. DB role change is used on next request even with old access token", async () => {
    const { loginRes } = await registerAndLogin("h@example.com");
    const token = loginRes.body.accessToken as string;
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.role).toBe("investigator");

    await User.updateOne({ email: "h@example.com" }, { $set: { role: "admin" } });

    const meAfter = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(meAfter.status).toBe(200);
    expect(meAfter.body.role).toBe("admin");

    const adminRes = await request(roleTestApp()).get("/admin-only").set("Authorization", `Bearer ${token}`);
    expect(adminRes.status).toBe(200);
  });
});
