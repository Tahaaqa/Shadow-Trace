import mongoose from "mongoose";
import { connectDb } from "../config/db";
import { validateEnv } from "../config/env";
import { Edge, Entity, Event, Finding, Investigation, User } from "../models";
import { hashPassword } from "../utils/auth";
import { deleteInvestigationData } from "../utils/investigation";
import { normalizeValue, upsertEdge, upsertEntity } from "../services/graph.service";
import { recordScoreAndRecommendationEvents } from "../services/scan.service";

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

  const existingSeeds = await Investigation.find({
    label: "Synthetic demo",
    inputValue: "synthetic.user@example.com",
  });
  for (const inv of existingSeeds) {
    await deleteInvestigationData(inv._id.toString());
  }

  const now = new Date();
  const investigation = await Investigation.create({
    ownerId: investigator._id,
    label: "Synthetic demo",
    inputType: "email",
    inputValue: normalizeValue("email", "synthetic.user@example.com"),
    status: "created",
    createdAt: now,
    completedAt: now,
  });

  const invId = investigation._id.toString();
  const mkEntity = (type: string, value: string, confidence = 0.9) =>
    upsertEntity(invId, { type, value, confidence, metadata: { synthetic: true } });

  const seedEmail = await mkEntity("email", "synthetic.user@example.com", 1);
  const username1 = await mkEntity("username", "synthetic_user", 0.92);
  const username2 = await mkEntity("username", "synth_user_2", 0.88);
  const domain = await mkEntity("domain", "example.com", 0.95);
  const profile1 = await mkEntity("profile", "https://profiles.example.com/synthetic_user", 0.9);
  const profile2 = await mkEntity("profile", "https://profiles.example.org/synthetic_user", 0.87);
  const profile3 = await mkEntity("profile", "https://profiles.example.net/synth_user_2", 0.84);
  const breach = await mkEntity("breach", "Synthetic Breach 2026", 0.93);
  const ip = await mkEntity("ip", "192.0.2.42", 0.8);

  const findings = await Finding.create([
    {
      investigationId: investigation._id,
      entityId: seedEmail._id,
      category: "breach",
      severity: "high",
      title: "Synthetic email found in breach dataset",
      source: "hibp",
      sourceUrl: "https://example.com/breach/synthetic",
      confidence: 0.95,
      discoveredAt: now,
      rawReference: "synthetic-breach-1",
    },
    {
      investigationId: investigation._id,
      entityId: profile1._id,
      category: "exposure",
      severity: "medium",
      title: "Synthetic public profile discovered",
      source: "spiderfoot",
      sourceUrl: "https://profiles.example.com/synthetic_user",
      confidence: 0.9,
      discoveredAt: now,
      rawReference: "synthetic-profile-1",
    },
    {
      investigationId: investigation._id,
      entityId: domain._id,
      category: "infrastructure",
      severity: "low",
      title: "Synthetic domain linked to identity",
      source: "intelowl",
      sourceUrl: "https://example.com",
      confidence: 0.8,
      discoveredAt: now,
      rawReference: "synthetic-domain-1",
    },
  ]);

  const [breachFinding, profileFinding, domainFinding] = findings;

  const mkEdge = (from: any, to: any, relationship: string, confidence = 0.85, evidenceId?: string) =>
    upsertEdge(invId, from._id.toString(), to._id.toString(), relationship, { confidence, evidenceId });

  await mkEdge(seedEmail, username1, "USES_EMAIL", 0.9);
  await mkEdge(seedEmail, username2, "USES_EMAIL", 0.82);
  await mkEdge(username1, domain, "OWNS_DOMAIN", 0.7, domainFinding?._id.toString());
  await mkEdge(username1, profile1, "HAS_PROFILE", 0.91, profileFinding?._id.toString());
  await mkEdge(username1, profile2, "HAS_PROFILE", 0.88);
  await mkEdge(username2, profile3, "HAS_PROFILE", 0.86);
  await mkEdge(seedEmail, breach, "FOUND_IN_BREACH", 0.95, breachFinding?._id.toString());
  await mkEdge(domain, ip, "OWNS_DOMAIN", 0.6, domainFinding?._id.toString());

  await Event.create([
    { investigationId: investigation._id, type: "SCAN_STARTED", payload: { synthetic: true }, createdAt: now },
    { investigationId: investigation._id, type: "ENTITY_DISCOVERED", payload: { entityType: "email", synthetic: true }, createdAt: now },
    { investigationId: investigation._id, type: "ENTITY_DISCOVERED", payload: { entityType: "username", synthetic: true }, createdAt: now },
    { investigationId: investigation._id, type: "RELATIONSHIP_INFERRED", payload: { relationship: "HAS_PROFILE", synthetic: true }, createdAt: now },
    { investigationId: investigation._id, type: "BREACH_FOUND", payload: { synthetic: true }, createdAt: now },
  ]);

  await recordScoreAndRecommendationEvents(investigation._id.toString());

  console.log(`Seed complete: investigation ${investigation._id.toString()}`);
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
