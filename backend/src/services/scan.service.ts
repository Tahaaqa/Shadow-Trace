import mongoose from "mongoose";
import { env } from "../config/env";
import { Event, Finding, Investigation, Scan } from "../models";
import { SyntheticProvider } from "../providers/synthetic.provider";
import { ProviderResult, ScanProvider } from "../providers/provider";
import { normalizeValue, upsertEdgeWithStatus, upsertEntityWithStatus } from "./graph.service";
import { writeAuditLog } from "../utils/audit";
import { Request } from "express";

const SCAN_SOURCE = "synthetic-scan";

const getProvider = (): ScanProvider => {
  if (env.scanProvider === "synthetic") return new SyntheticProvider();
  throw new Error("provider not available");
};

export const recordEvent = async (
  investigationId: string,
  type: string,
  payload: Record<string, unknown>
): Promise<void> => {
  await Event.create({ investigationId, type, payload, createdAt: new Date() });
};

const safeErrorMessage = (_err: unknown): string => "Scan failed";

const toObjectId = (id: string) => new mongoose.Types.ObjectId(id);

export const recoverInterruptedScans = async (): Promise<number> => {
  const runningScans = await Scan.find({ status: "running" }).select({ _id: 1, investigationId: 1 }).lean();
  if (runningScans.length === 0) return 0;
  const now = new Date();
  for (const scan of runningScans) {
    const scanId = scan._id.toString();
    const invId = scan.investigationId.toString();
    await Scan.updateOne(
      { _id: scan._id, status: "running" },
      { $set: { status: "failed", finishedAt: now, error: "Interrupted by server restart" } }
    );
    await Investigation.updateOne(
      { _id: scan.investigationId, status: "running" },
      { $set: { status: "failed", completedAt: now } }
    );
    await recordEvent(invId, "SCAN_FAILED", { scanId, reason: "interrupted" });
  }
  return runningScans.length;
};

const findPreviousStatus = (investigation: any): string => {
  if (investigation.completedAt) return "completed";
  return "created";
};

export interface StartScanResult {
  status: number;
  body: Record<string, unknown>;
}

export const startScan = async (
  ownerId: string,
  investigationId: string,
  req: Request
): Promise<StartScanResult> => {
  if (!mongoose.isValidObjectId(investigationId)) {
    return { status: 404, body: { message: "Not found" } };
  }

  const investigation = await Investigation.findOne({ _id: investigationId, ownerId });
  if (!investigation) {
    return { status: 404, body: { message: "Not found" } };
  }

  // Daily cap BEFORE lock (soft limit)
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const ownedIds = await Investigation.find({ ownerId }).distinct("_id");
  const scansLast24h = await Scan.countDocuments({
    investigationId: { $in: ownedIds },
    startedAt: { $gte: since },
  });
  if (scansLast24h > env.scanDailyLimit) {
    return { status: 429, body: { message: "Scan daily limit exceeded" } };
  }

  const locked = await Investigation.findOneAndUpdate(
    { _id: investigationId, ownerId, status: { $ne: "running" } },
    { $set: { status: "running" } },
    { new: false }
  );

  if (!locked) {
    const current = await Investigation.findOne({ _id: investigationId, ownerId }).select({ status: 1 }).lean();
    if (!current) return { status: 404, body: { message: "Not found" } };
    if (current.status === "running") {
      const runningScan = await Scan.findOne({ investigationId, status: "running" })
        .sort({ startedAt: -1 })
        .select({ _id: 1 })
        .lean();
      if (runningScan) {
        return { status: 409, body: { message: "Scan already running", scanId: runningScan._id.toString() } };
      }
      return { status: 409, body: { message: "Scan already running" } };
    }
    return { status: 409, body: { message: "Investigation cannot be scanned in current state" } };
  }

  const previousStatus = locked.status as string;
  try {
    const completedCount = await Scan.countDocuments({ investigationId, status: "completed" });
    const scanNumber = completedCount + 1;
    const scan = await Scan.create({
      investigationId: toObjectId(investigationId),
      provider: env.scanProvider,
      externalScanId: `local-${new mongoose.Types.ObjectId().toString()}`,
      status: "running",
      startedAt: new Date(),
      finishedAt: null,
      error: null,
    });
    const scanId = scan._id.toString();

    await recordEvent(investigationId, "SCAN_STARTED", { scanId, scanNumber });
    await writeAuditLog("SCAN_STARTED", req, {
      userId: ownerId,
      meta: { investigationId, scanId, scanNumber },
    });

    setImmediate(() => {
      void runScanBackground({
        ownerId,
        investigationId,
        scanId,
        scanNumber,
        inputType: locked.inputType as "email" | "username" | "domain",
        inputValue: locked.inputValue,
        previousStatus,
      });
    });

    return { status: 202, body: { scanId, status: "running" } };
  } catch (_err) {
    await Investigation.updateOne({ _id: investigationId, status: "running" }, { $set: { status: "failed", completedAt: new Date() } });
    return { status: 500, body: { message: "Failed to start scan" } };
  }
};

interface BackgroundCtx {
  ownerId: string;
  investigationId: string;
  scanId: string;
  scanNumber: number;
  inputType: "email" | "username" | "domain";
  inputValue: string;
  previousStatus: string;
}

const markFailed = async (ctx: BackgroundCtx, reason: string): Promise<void> => {
  const now = new Date();
  await Scan.updateOne(
    { _id: ctx.scanId, status: "running" },
    { $set: { status: "failed", finishedAt: now, error: reason } }
  );
  await Investigation.updateOne(
    { _id: ctx.investigationId, status: "running" },
    { $set: { status: "failed", completedAt: now } }
  );
  await recordEvent(ctx.investigationId, "SCAN_FAILED", { scanId: ctx.scanId, reason: "failed" });
  await writeAuditLog("SCAN_FAILED", { ip: "system", socket: { remoteAddress: "system" }, get: () => "system" } as unknown as Request, {
    userId: ctx.ownerId,
    meta: { investigationId: ctx.investigationId, scanId: ctx.scanId },
  });
};

const runScanBackground = async (ctx: BackgroundCtx): Promise<void> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.scanTimeoutMs);
  try {
    const provider = getProvider();
    const resultPromise = provider.run({
      investigationId: ctx.investigationId,
      inputType: ctx.inputType,
      inputValue: ctx.inputValue,
      scanNumber: ctx.scanNumber,
      signal: controller.signal,
    });
    const result = await resultPromise;
    clearTimeout(timeout);
    if (controller.signal.aborted) {
      await markFailed(ctx, "Scan timed out");
      return;
    }
    await persistResult(ctx, result, controller.signal);
  } catch (_err) {
    clearTimeout(timeout);
    const reason = controller.signal.aborted ? "Scan timed out" : safeErrorMessage(_err);
    try {
      await markFailed(ctx, reason);
    } catch {
      // no-op: background failure should not crash process
    }
  }
};

const persistResult = async (ctx: BackgroundCtx, result: ProviderResult, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) {
    await markFailed(ctx, "Scan timed out");
    return;
  }

  // 1) entities
  const entityIdByRef = new Map<string, string>();
  for (const e of result.entities) {
    if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }
    const normalized = normalizeValue(e.type, e.value);
    const ref = `${e.type}:${normalized}`;
    const { doc, created } = await upsertEntityWithStatus(ctx.investigationId, {
      type: e.type,
      value: e.value,
      confidence: e.confidence,
      metadata: { provider: "synthetic-scan" },
    });
    entityIdByRef.set(ref, doc._id.toString());
    if (created) {
      await recordEvent(ctx.investigationId, "ENTITY_DISCOVERED", {
        scanId: ctx.scanId,
        entityId: doc._id.toString(),
        type: e.type,
      });
    }
  }

  if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }

  // 2) edges (evidence linked after findings; we map evidenceKey->findingId in third pass)
  const edgeDocsByEvidenceKey = new Map<string, string[]>();
  for (const edge of result.edges) {
    if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }
    const fromId = entityIdByRef.get(edge.fromRef);
    const toId = entityIdByRef.get(edge.toRef);
    if (!fromId || !toId || fromId === toId) continue;
    const { doc, created } = await upsertEdgeWithStatus(ctx.investigationId, fromId, toId, edge.relationship, {
      confidence: edge.confidence,
    });
    if (edge.evidenceKey) {
      const arr = edgeDocsByEvidenceKey.get(edge.evidenceKey) || [];
      arr.push(doc._id.toString());
      edgeDocsByEvidenceKey.set(edge.evidenceKey, arr);
    }
    if (created) {
      await recordEvent(ctx.investigationId, "RELATIONSHIP_INFERRED", {
        scanId: ctx.scanId,
        edgeId: doc._id.toString(),
        relationship: edge.relationship,
      });
    }
  }

  if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }

  // 3) findings upsert
  const currentKeys = new Set<string>();
  const findingIdByKey = new Map<string, string>();
  for (const f of result.findings) {
    if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }
    const entityId = entityIdByRef.get(f.entityRef);
    if (!entityId) continue;
    currentKeys.add(f.key);
    const existing = await Finding.findOne({
      investigationId: ctx.investigationId,
      source: SCAN_SOURCE,
      rawReference: f.key,
    }).select({ _id: 1 }).lean();
    const doc = await Finding.findOneAndUpdate(
      { investigationId: ctx.investigationId, source: SCAN_SOURCE, rawReference: f.key },
      {
        $set: {
          entityId,
          category: f.category,
          severity: f.severity,
          title: f.title,
          source: SCAN_SOURCE,
          sourceUrl: f.sourceUrl,
          confidence: f.confidence,
          rawReference: f.key,
        },
        $setOnInsert: {
          investigationId: ctx.investigationId,
          discoveredAt: new Date(),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    if (!doc) continue;
    findingIdByKey.set(f.key, doc._id.toString());
    if (!existing) {
      await recordEvent(ctx.investigationId, "BREACH_FOUND", {
        scanId: ctx.scanId,
        findingId: doc._id.toString(),
        category: f.category,
        key: f.key,
      });
    }
  }

  if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }

  // Link edge evidenceIds to findings by evidenceKey
  for (const [key, edgeIds] of edgeDocsByEvidenceKey.entries()) {
    const findingId = findingIdByKey.get(key);
    if (!findingId) continue;
    for (const edgeId of edgeIds) {
      if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }
      await mongoose.model("Edge").updateOne({ _id: edgeId }, { $addToSet: { evidenceIds: toObjectId(findingId) } });
    }
  }

  if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }

  // SUCCESS PATH ONLY: remove synthetic-scan findings not present
  const staleFindings = await Finding.find({
    investigationId: ctx.investigationId,
    source: SCAN_SOURCE,
    rawReference: { $nin: Array.from(currentKeys) },
  }).select({ _id: 1, title: 1, rawReference: 1 }).lean();

  for (const stale of staleFindings) {
    if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }
    await Finding.deleteOne({ _id: stale._id, source: SCAN_SOURCE });
    await recordEvent(ctx.investigationId, "FINDING_REMOVED", {
      scanId: ctx.scanId,
      findingId: stale._id.toString(),
      key: stale.rawReference,
      title: stale.title,
    });
  }

  if (signal.aborted) { await markFailed(ctx, "Scan timed out"); return; }

  const now = new Date();
  const scanUpdated = await Scan.updateOne(
    { _id: ctx.scanId, status: "running" },
    { $set: { status: "completed", finishedAt: now, error: "" } }
  );
  const invUpdated = await Investigation.updateOne(
    { _id: ctx.investigationId, status: "running" },
    { $set: { status: "completed", completedAt: now } }
  );

  if (scanUpdated.modifiedCount > 0 || invUpdated.modifiedCount > 0) {
    await recordEvent(ctx.investigationId, "SCAN_COMPLETED", { scanId: ctx.scanId, scanNumber: ctx.scanNumber });
    await writeAuditLog("SCAN_COMPLETED", { ip: "system", socket: { remoteAddress: "system" }, get: () => "system" } as unknown as Request, {
      userId: ctx.ownerId,
      meta: { investigationId: ctx.investigationId, scanId: ctx.scanId },
    });
  }
};
