import { Edge, Entity, Event, Finding, Investigation, Scan, User } from "../src/models";
import { DEMO_INPUT, DEMO_LABEL, seedAll } from "../src/scripts/seed";

describe("seed", () => {
  const prev = { admin: process.env.SEED_ADMIN_PASSWORD, inv: process.env.SEED_INVESTIGATOR_PASSWORD };

  beforeAll(() => {
    process.env.SEED_ADMIN_PASSWORD = "SeedAdminPassword123!";
    process.env.SEED_INVESTIGATOR_PASSWORD = "SeedInvestigator123!";
  });

  afterAll(() => {
    process.env.SEED_ADMIN_PASSWORD = prev.admin;
    process.env.SEED_INVESTIGATOR_PASSWORD = prev.inv;
  });

  test("creates only the admin and investigator accounts, no investigation or demo data, idempotently", async () => {
    await seedAll();
    await seedAll();

    expect(await User.countDocuments({ email: "admin@shadowtrace.test", role: "admin" })).toBe(1);
    expect(await User.countDocuments({ email: "investigator@shadowtrace.test", role: "investigator" })).toBe(1);
    expect(await Investigation.countDocuments({})).toBe(0);
    for (const m of [Entity, Edge, Finding, Event, Scan] as any[]) {
      expect(await m.countDocuments({})).toBe(0);
    }
  }, 30000);

  test("removes the demo investigation that older seeds created, with its data", async () => {
    await seedAll();
    const investigator = await User.findOne({ email: "investigator@shadowtrace.test" }).lean();
    const now = new Date();
    const demo = await Investigation.create({ ownerId: investigator!._id, label: DEMO_LABEL, inputType: "email", inputValue: DEMO_INPUT, status: "completed", createdAt: now, completedAt: now });
    await Entity.create({ investigationId: demo._id, type: "email", value: DEMO_INPUT, normalizedValue: DEMO_INPUT, confidence: 1, metadata: {}, firstSeenAt: now, lastSeenAt: now });
    await Event.create({ investigationId: demo._id, type: "SCAN_STARTED", payload: {}, createdAt: now });

    await seedAll();

    expect(await Investigation.countDocuments({})).toBe(0);
    expect(await Entity.countDocuments({ investigationId: demo._id })).toBe(0);
    expect(await Event.countDocuments({ investigationId: demo._id })).toBe(0);
  }, 30000);
});
