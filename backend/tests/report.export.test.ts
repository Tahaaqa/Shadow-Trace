import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { AuditLog, User } from "../src/models";

const auth = async (email: string) => (await registerAndLogin(email)).loginRes.body.accessToken as string;
const createInvestigation = async (token: string) => {
  const res = await request(app)
    .post("/api/investigations")
    .set("Authorization", `Bearer ${token}`)
    .send({ label: "Export test", inputType: "email", inputValue: "export.user@example.com", consent: true });
  expect(res.status).toBe(201);
  return res.body as { _id: string };
};
const exportUrl = (id: string) => `/api/investigations/${id}/report/export`;

describe("POST /api/investigations/:id/report/export", () => {
  test("owner gets 204 with an empty body and exactly one REPORT_EXPORTED audit row", async () => {
    const token = await auth("exp1@example.com");
    const inv = await createInvestigation(token);
    const res = await request(app).post(exportUrl(inv._id)).set("Authorization", `Bearer ${token}`).send({ format: "print" });
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    const rows = await AuditLog.find({ action: "REPORT_EXPORTED" }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toEqual({ investigationId: inv._id, format: "print" });
  });

  test("the audit row contains no score or finding data", async () => {
    const token = await auth("exp2@example.com");
    const inv = await createInvestigation(token);
    await request(app).post(exportUrl(inv._id)).set("Authorization", `Bearer ${token}`).send({ format: "print" });
    const row = await AuditLog.findOne({ action: "REPORT_EXPORTED" }).lean();
    expect(Object.keys(row!.meta as object).sort()).toEqual(["format", "investigationId"]);
    const json = JSON.stringify(row).toLowerCase();
    for (const word of ["score", "finding", "band", "recommendation", "disclaimer", "components"]) {
      expect(json).not.toContain(word);
    }
  });

  test("another user gets 404 and no audit row is written", async () => {
    const owner = await auth("exp3@example.com");
    const other = await auth("exp4@example.com");
    const inv = await createInvestigation(owner);
    const res = await request(app).post(exportUrl(inv._id)).set("Authorization", `Bearer ${other}`).send({ format: "print" });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Not found" });
    expect(await AuditLog.countDocuments({ action: "REPORT_EXPORTED" })).toBe(0);
  });

  test("malformed id gets 404", async () => {
    const token = await auth("exp5@example.com");
    const res = await request(app).post(exportUrl("not-an-id")).set("Authorization", `Bearer ${token}`).send({ format: "print" });
    expect(res.status).toBe(404);
  });

  test("admin gets 403", async () => {
    await registerAndLogin("exp6@example.com");
    await User.updateOne({ email: "exp6@example.com" }, { $set: { role: "admin" } });
    const login = await request(app).post("/api/auth/login").send({ email: "exp6@example.com", password: "password123456" });
    const owner = await auth("exp7@example.com");
    const inv = await createInvestigation(owner);
    const res = await request(app).post(exportUrl(inv._id)).set("Authorization", `Bearer ${login.body.accessToken}`).send({ format: "print" });
    expect(res.status).toBe(403);
    expect(await AuditLog.countDocuments({ action: "REPORT_EXPORTED" })).toBe(0);
  });

  test("an invalid format or body gets 400 and no audit row", async () => {
    const token = await auth("exp8@example.com");
    const inv = await createInvestigation(token);
    for (const body of [{ format: "pdf" }, {}, { format: "print", extra: 1 }, { format: ["print"] }]) {
      const res = await request(app).post(exportUrl(inv._id)).set("Authorization", `Bearer ${token}`).send(body);
      expect(res.status).toBe(400);
    }
    expect(await AuditLog.countDocuments({ action: "REPORT_EXPORTED" })).toBe(0);
  });

  test("without a token gets 401", async () => {
    const res = await request(app).post(exportUrl("507f1f77bcf86cd799439011")).send({ format: "print" });
    expect(res.status).toBe(401);
  });
});
