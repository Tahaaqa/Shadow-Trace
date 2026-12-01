import { Edge, Entity, Event, Finding, Investigation, Scan, User } from "../src/models";
import { runSeed } from "../src/scripts/seed";

const assertNoOrphans = async (investigationId: string) => {
  expect(await Entity.countDocuments({ investigationId })).toBe(0);
  expect(await Edge.countDocuments({ investigationId })).toBe(0);
  expect(await Finding.countDocuments({ investigationId })).toBe(0);
  expect(await Event.countDocuments({ investigationId })).toBe(0);
  expect(await Scan.countDocuments({ investigationId })).toBe(0);
};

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

  test("seed is idempotent and leaves no orphans, even after investigator recreation", async () => {
    await runSeed();
    await runSeed();

    let demos = await Investigation.find({ label: "Synthetic demo", inputValue: "synthetic.user@example.com" });
    expect(demos).toHaveLength(1);

    await User.deleteOne({ email: "investigator@shadowtrace.test" });
    await runSeed();

    demos = await Investigation.find({ label: "Synthetic demo", inputValue: "synthetic.user@example.com" });
    expect(demos).toHaveLength(1);

    const demoId = demos[0]._id.toString();
    expect(await Entity.countDocuments({ investigationId: demoId })).toBeGreaterThan(0);
    expect(await Edge.countDocuments({ investigationId: demoId })).toBeGreaterThan(0);
    expect(await Finding.countDocuments({ investigationId: demoId })).toBeGreaterThan(0);
    expect(await Event.countDocuments({ investigationId: demoId })).toBeGreaterThan(0);

    const allInvestigations = await Investigation.find({ label: "Synthetic demo", inputValue: "synthetic.user@example.com" });
    for (const inv of allInvestigations) {
      if (inv._id.toString() !== demoId) {
        await assertNoOrphans(inv._id.toString());
      }
    }

    // ensure no orphaned children exist for any non-existent demo investigation ids is implicit via single demo;
    // also verify total child counts belong only to the one demo
    expect(await Entity.countDocuments({ investigationId: { $ne: demoId } })).toBe(0);
    expect(await Edge.countDocuments({ investigationId: { $ne: demoId } })).toBe(0);
    expect(await Finding.countDocuments({ investigationId: { $ne: demoId } })).toBe(0);
    expect(await Event.countDocuments({ investigationId: { $ne: demoId } })).toBe(0);
    expect(await Scan.countDocuments({ investigationId: { $ne: demoId } })).toBe(0);
  }, 30000);
});
