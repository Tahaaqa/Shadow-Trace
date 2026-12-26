import mongoose from "mongoose";
import { connectDb } from "../config/db";
import { validateEnv } from "../config/env";
import { Edge, Entity, Event, Finding, Investigation, User } from "../models";
import { hashPassword } from "../utils/auth";
import { deleteInvestigationData } from "../utils/investigation";

const requireSeedPassword = (name: string, value: string | undefined): string => {
  if (!value || value.length < 12 || value.startsWith("replace-me")) {
    throw new Error(`${name} must be set, at least 12 chars, and not start with "replace-me"`);
  }
  return value;
};

const upsertUser = async (email: string, password: string, role: "admin" | "investigator") => {
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const existing = await User.findOne({ email });
  if (existing) {
    existing.passwordHash = passwordHash;
    existing.role = role;
    existing.mfaEnabled = false;
    existing.lastLoginAt = now;
    await existing.save();
    return existing;
  }
  return User.create({
    email,
    passwordHash,
    role,
    mfaEnabled: false,
    createdAt: now,
    lastLoginAt: now,
  });
};

export const DEMO_LABEL = "Synthetic demo";
export const DEMO_INPUT = "synthetic.user@example.com";

/** Creates ONLY the admin and investigator accounts (passwords from env). No investigations or demo data. */
export const seedAll = async (): Promise<void> => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Seed script must not run when NODE_ENV=production");
  }
  validateEnv();

  const adminPassword = requireSeedPassword("SEED_ADMIN_PASSWORD", process.env.SEED_ADMIN_PASSWORD);
  const investigatorPassword = requireSeedPassword(
    "SEED_INVESTIGATOR_PASSWORD",
    process.env.SEED_INVESTIGATOR_PASSWORD
  );

  await upsertUser("admin@shadowtrace.test", adminPassword, "admin");
  const investigator = await upsertUser("investigator@shadowtrace.test", investigatorPassword, "investigator");

  // Remove the demo investigation that earlier seed versions created (only that exact seeded record).
  const oldDemos = await Investigation.find({ ownerId: investigator._id, label: DEMO_LABEL, inputValue: DEMO_INPUT }).select({ _id: 1 }).lean();
  for (const inv of oldDemos) {
    await deleteInvestigationData(inv._id.toString());
  }

  console.log("Seed complete: admin and investigator accounts are ready.");
};

export const runSeed = seedAll;

const isDirectRun = require.main === module;

if (isDirectRun) {
  (async () => {
    await connectDb();
    await Promise.all(Object.values({ User, Investigation, Entity, Edge, Finding, Event }).map((m) => m.init()));
    await seedAll();
  })()
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error("Seed failed:", message);
      process.exit(1);
    })
    .finally(async () => {
      await mongoose.connection.close().catch(() => undefined);
    });
}
