import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { env } from "../config/env";
import { Edge, Entity, Event, Finding, Investigation, Scan } from "../models";
import { SyntheticProvider } from "../providers/synthetic.provider";
import { SpiderFootProvider } from "../providers/spiderfoot.provider";
import { XposedOrNotProvider } from "../providers/xposedornot.provider";
import { MaigretProvider } from "../providers/maigret.provider";
import { ProviderError, ProviderResult, ScanProvider } from "../providers/provider";
import { normalizeValue, upsertEdgeWithStatus, upsertEntityWithStatus } from "./graph.service";
import { writeAuditLog } from "../utils/audit";
import { Request } from "express";
import { computeScore, hasScoreChanged } from "./scoring/score";
import { generateRecommendations } from "./scoring/recommendations";
import { scoreModelVersion } from "./scoring/scoring.config";

const SCAN_SOURCE = "synthetic-scan";

/** Provider registry. null = known name, not available. */
const PROVIDERS: Record<string, (() => ScanProvider) | null> = {
  synthetic: () => new SyntheticProvider(),
  spiderfoot: () => new SpiderFootProvider(),
  xposedornot: () => new XposedOrNotProvider(),
  maigret: () => new MaigretProvider(),
};

/** Runs in progress per provider in this process (for maxConcurrent). */
const activeRuns = new Map<string, number>();

export const recordEvent = async (
  investigationId: string,
  type: string,
  payload: Record<string, unknown>,
  createdAt = new Date()
): Promise<void> => {
  await Event.create({ investigationId, type, payload, createdAt });
};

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
    await recordEvent(invId, "SCAN_FAILED", { scanId, reason: "interrupted" }, now);
  }
  return runningScans.length;
};

export const recommendationHashInput = (recommendations: Array<{ ruleId: string; priority: string; affectedCount: number }>): string[] =>
  recommendations.map((r) => `${r.ruleId}:${r.priority}:${r.affectedCount}`).sort();

export const hashRecommendationState = (recommendations: Array<{ ruleId: string; priority: string; affectedCount: number }>): string =>
  createHash("sha256").update(recommendationHashInput(recommendations).join("|")).digest("hex");
const componentsMap = (components: any[]) => {
  const out: Record<string, number> = {};
  for (const c of components || []) out[c.key] = c.value;
  return out;
};

const findSeedEntityId = async (investigation: any): Promise<string | null> => {
  const normalized = normalizeValue(String(investigation.inputType), String(investigation.inputValue));
  const seed = await Entity.findOne({ investigationId: investigation._id, type: investigation.inputType, normalizedValue: normalized }).select({ _id: 1 }).lean();
  return seed?._id?.toString() ?? null;
};

export const recordScoreAndRecommendationEvents = async (
  investigationId: string,
  signal?: AbortSignal
): Promise<{ scoreChanged: boolean; recommendationChanged: boolean }> => {
  if (signal?.aborted) return { scoreChanged: false, recommendationChanged: false };
  const investigation = await Investigation.findById(investigationId).lean();
  if (!investigation) return { scoreChanged: false, recommendationChanged: false };

  const [findings, entities, edges] = await Promise.all([
    Finding.find({ investigationId }).sort({ discoveredAt: -1, _id: -1 }).limit(500).lean(),
    Entity.find({ investigationId }).sort({ confidence: -1, _id: 1 }).limit(1000).lean(),
    Edge.find({ investigationId }).sort({ confidence: -1, _id: 1 }).limit(3000).lean(),
  ]);
  if (signal?.aborted) return { scoreChanged: false, recommendationChanged: false };

  const seedEntityId = await findSeedEntityId(investigation);
  const now = new Date();
  const score = computeScore({ findings, entities, edges, seedEntityId, now });

  const lastScoreEvent = await Event.findOne({ investigationId, type: "SCORE_CHANGED" }).sort({ createdAt: -1, _id: -1 }).lean();
  let scoreChanged = false;
  if (hasScoreChanged(lastScoreEvent?.payload, score)) {
    if (signal?.aborted) return { scoreChanged: false, recommendationChanged: false };
    const prevPayload = lastScoreEvent?.payload as any;
    await recordEvent(investigationId, "SCORE_CHANGED", {
      from: prevPayload ? prevPayload.to ?? null : null,
      to: score.value,
      bandFrom: prevPayload ? prevPayload.bandTo ?? null : null,
      bandTo: score.band,
      delta: prevPayload ? score.value - Number(prevPayload.to ?? 0) : score.value,
      components: componentsMap(score.components),
      previousComponents: prevPayload ? prevPayload.components ?? null : null,
      modelVersion: scoreModelVersion,
    }, now);
    scoreChanged = true;
  }

  if (signal?.aborted) return { scoreChanged, recommendationChanged: false };
  const recommendations = generateRecommendations({ findings, entities, edges, seedEntityId });
  const idsHash = hashRecommendationState(recommendations);
  const lastRecEvent = await Event.findOne({ investigationId, type: "RECOMMENDATION_GENERATED" }).sort({ createdAt: -1, _id: -1 }).lean();
  let recommendationChanged = false;
  const prevHash = String((lastRecEvent?.payload as any)?.idsHash ?? "");
  if (prevHash !== idsHash) {
    if (signal?.aborted) return { scoreChanged, recommendationChanged: false };
    await recordEvent(investigationId, "RECOMMENDATION_GENERATED", { count: recommendations.length, idsHash }, now);
    recommendationChanged = true;
  }
  return { scoreChanged, recommendationChanged };
};

export interface StartScanResult { status: number; body: Record<string, unknown>; }

export const startScan = async (ownerId: string, investigationId: string, req: Request): Promise<StartScanResult> => {
  if (!mongoose.isValidObjectId(investigationId)) return { status: 404, body: { message: "Not found" } };
  const investigation = await Investigation.findOne({ _id: investigationId, ownerId });
  if (!investigation) return { status: 404, body: { message: "Not found" } };

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const ownedIds = await Investigation.find({ ownerId }).distinct("_id");
  const scansLast24h = await Scan.countDocuments({ investigationId: { $in: ownedIds }, startedAt: { $gte: since } });
  if (scansLast24h > env.scanDailyLimit) return { status: 429, body: { message: "Scan daily limit exceeded" } };

  const locked = await Investigation.findOneAndUpdate(
    { _id: investigationId, ownerId, status: { $ne: "running" } },
    { $set: { status: "running" } },
    { new: false }
  );
  if (!locked) {
    const current = await Investigation.findOne({ _id: investigationId, ownerId }).select({ status: 1 }).lean();
    if (!current) return { status: 404, body: { message: "Not found" } };
    if (current.status === "running") {
      const runningScan = await Scan.findOne({ investigationId, status: "running" }).sort({ startedAt: -1 }).select({ _id: 1 }).lean();
      if (runningScan) return { status: 409, body: { message: "Scan already running", scanId: runningScan._id.toString() } };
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
      provider: env.scanProviders.join(",").slice(0, 120),
      externalScanId: `local-${new mongoose.Types.ObjectId().toString()}`,
      status: "running",
      startedAt: new Date(),
      finishedAt: null,
      error: null,
    });
    const scanId = scan._id.toString();
    await recordEvent(investigationId, "SCAN_STARTED", { scanId, scanNumber });
    await writeAuditLog("SCAN_STARTED", req, { userId: ownerId, meta: { investigationId, scanId, scanNumber } });

    setImmediate(() => {
      void runScanBackground({
        ownerId, investigationId, scanId, scanNumber,
        inputType: locked.inputType as "email" | "username" | "domain",
        inputValue: locked.inputValue, previousStatus,
      });
    });
    return { status: 202, body: { scanId, status: "running" } };
  } catch (_err) {
    await Investigation.updateOne({ _id: investigationId, status: "running" }, { $set: { status: "failed", completedAt: new Date() } });
    return { status: 500, body: { message: "Failed to start scan" } };
  }
};

interface BackgroundCtx { ownerId: string; investigationId: string; scanId: string; scanNumber: number; inputType: "email"|"username"|"domain"; inputValue: string; previousStatus: string; }

const systemReq = () => ({ ip: "system", socket: { remoteAddress: "system" }, get: () => "system" } as unknown as Request);

const markFailed = async (ctx: BackgroundCtx, reason: string): Promise<void> => {
  const now = new Date();
  await Scan.updateOne({ _id: ctx.scanId, status: "running" }, { $set: { status: "failed", finishedAt: now, error: reason } });
  await Investigation.updateOne({ _id: ctx.investigationId, status: "running" }, { $set: { status: "failed", completedAt: now } });
  await recordEvent(ctx.investigationId, "SCAN_FAILED", { scanId: ctx.scanId, reason: "failed" }, now);
  await writeAuditLog("SCAN_FAILED", systemReq(), { userId: ctx.ownerId, meta: { investigationId: ctx.investigationId, scanId: ctx.scanId } });
};

type ProviderOutcome =
  | { name: string; status: "completed"; provider: ScanProvider; result: ProviderResult; ms: number }
  | { name: string; status: "failed"; reason: string; ms: number }
  | { name: string; status: "skipped"; reason: string };

/** Runs one provider with its own timeout + the shared signal. Never throws; a late result after timeout is dropped. */
const runProvider = async (name: string, ctx: BackgroundCtx, shared: AbortSignal): Promise<ProviderOutcome> => {
  const factory = PROVIDERS[name];
  if (!factory) return { name, status: "skipped", reason: "not available" };
  const provider = factory();
  if (!provider.supports(ctx.inputType)) return { name, status: "skipped", reason: "input type not supported" };
  const running = activeRuns.get(name) ?? 0;
  if (provider.maxConcurrent !== undefined && running >= provider.maxConcurrent) return { name, status: "skipped", reason: "provider busy" };

  activeRuns.set(name, running + 1);
  const started = Date.now();
  const own = new AbortController();
  const timer = setTimeout(() => own.abort(), provider.timeoutMs ?? env.scanTimeoutMs);
  const signal = AbortSignal.any([shared, own.signal]);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new ProviderError("aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => undefined);

  let run: Promise<ProviderResult>;
  try {
    run = provider.run({
      investigationId: ctx.investigationId,
      inputType: ctx.inputType,
      inputValue: ctx.inputValue,
      scanNumber: ctx.scanNumber,
      signal,
      onExternalScanId: (externalScanId) => {
        void Scan.updateOne({ _id: ctx.scanId }, { $set: { externalScanId: String(externalScanId).slice(0, 64) } }).catch(() => undefined);
      },
    });
  } catch (err) {
    run = Promise.reject(err);
  }
  // the slot is released when the provider really stops (including its own cleanup)
  void run.catch(() => undefined).finally(() => activeRuns.set(name, Math.max(0, (activeRuns.get(name) ?? 1) - 1)));

  try {
    const result = await Promise.race([run, aborted]);
    if (signal.aborted) throw new ProviderError("aborted");
    return { name, status: "completed", provider, result, ms: Date.now() - started };
  } catch (err) {
    const reason = own.signal.aborted
      ? "timed out"
      : shared.aborted
        ? "aborted"
        : err instanceof ProviderError && err.safeMessage !== "aborted"
          ? err.safeMessage.slice(0, 120)
          : "provider error";
    return { name, status: "failed", reason, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
};

const failureReason = (outcomes: ProviderOutcome[]): string => {
  const ran = outcomes.filter((o): o is Extract<ProviderOutcome, { status: "failed" }> => o.status === "failed");
  if (ran.length === 0) return "No source available for this input";
  if (ran.length === 1) return ran[0].reason === "timed out" ? "Scan timed out" : ran[0].reason;
  return "All sources failed";
};

const runScanBackground = async (ctx: BackgroundCtx): Promise<void> => {
  // scan-wide cancellation shared by every provider
  const shared = new AbortController();
  try {
    const names = env.scanProviders;
    const settled = await Promise.allSettled(names.map((n) => runProvider(n, ctx, shared.signal)));
    const outcomes: ProviderOutcome[] = settled.map((s, i) =>
      s.status === "fulfilled" ? s.value : { name: names[i], status: "failed", reason: "provider error", ms: 0 }
    );

    for (const o of outcomes) {
      if (o.status === "completed") {
        await recordEvent(ctx.investigationId, "PROVIDER_COMPLETED", { scanId: ctx.scanId, provider: o.name, entities: o.result.entities.length, findings: o.result.findings.length, ms: o.ms });
      } else if (o.status === "failed") {
        await recordEvent(ctx.investigationId, "PROVIDER_FAILED", { scanId: ctx.scanId, provider: o.name, reason: o.reason });
      } else {
        await recordEvent(ctx.investigationId, "PROVIDER_SKIPPED", { scanId: ctx.scanId, provider: o.name, reason: o.reason });
      }
    }

    const succeeded = outcomes.filter((o): o is Extract<ProviderOutcome, { status: "completed" }> => o.status === "completed");
    if (succeeded.length === 0) {
      await markFailed(ctx, failureReason(outcomes));
      return;
    }

    // merge through the same upsert path; entities dedupe across providers
    const entityIdByRef = new Map<string, string>();
    for (const o of succeeded) {
      await persistProviderResult(ctx, o.result, o.provider, entityIdByRef);
    }
    await recordScoreAndRecommendationEvents(ctx.investigationId);

    const now = new Date();
    const scanUpdated = await Scan.updateOne({ _id: ctx.scanId, status: "running" }, { $set: { status: "completed", finishedAt: now, error: "" } });
    const invUpdated = await Investigation.updateOne({ _id: ctx.investigationId, status: "running" }, { $set: { status: "completed", completedAt: now } });
    if (scanUpdated.modifiedCount > 0 || invUpdated.modifiedCount > 0) {
      await recordEvent(ctx.investigationId, "SCAN_COMPLETED", { scanId: ctx.scanId, scanNumber: ctx.scanNumber }, now);
      await writeAuditLog("SCAN_COMPLETED", systemReq(), { userId: ctx.ownerId, meta: { investigationId: ctx.investigationId, scanId: ctx.scanId } });
    }
  } catch {
    try { await markFailed(ctx, "Scan failed"); } catch { /* no-op */ }
  }
};

/** Persists one SUCCESSFUL provider's result. Stale-finding removal is limited to that provider's sources. */
const persistProviderResult = async (ctx: BackgroundCtx, result: ProviderResult, provider: ScanProvider, entityIdByRef: Map<string, string>): Promise<void> => {
  for (const e of result.entities) {
    const ref = `${e.type}:${normalizeValue(e.type, e.value)}`;
    const { doc, created } = await upsertEntityWithStatus(ctx.investigationId, { type: e.type, value: e.value, confidence: e.confidence, metadata: { provider: provider.name } });
    entityIdByRef.set(ref, doc._id.toString());
    if (created) await recordEvent(ctx.investigationId, "ENTITY_DISCOVERED", { scanId: ctx.scanId, entityId: doc._id.toString(), type: e.type });
  }

  const edgeDocsByEvidenceKey = new Map<string, string[]>();
  for (const edge of result.edges) {
    const fromId = entityIdByRef.get(edge.fromRef);
    const toId = entityIdByRef.get(edge.toRef);
    if (!fromId || !toId || fromId === toId) continue;
    const { doc, created } = await upsertEdgeWithStatus(ctx.investigationId, fromId, toId, edge.relationship, { confidence: edge.confidence });
    if (edge.evidenceKey) {
      const arr = edgeDocsByEvidenceKey.get(edge.evidenceKey) || [];
      arr.push(doc._id.toString());
      edgeDocsByEvidenceKey.set(edge.evidenceKey, arr);
    }
    if (created) await recordEvent(ctx.investigationId, "RELATIONSHIP_INFERRED", { scanId: ctx.scanId, edgeId: doc._id.toString(), relationship: edge.relationship });
  }

  const currentKeys = new Set<string>();
  const findingIdByKey = new Map<string, string>();
  for (const f of result.findings) {
    const entityId = entityIdByRef.get(f.entityRef);
    if (!entityId) continue;
    const source = f.source ?? SCAN_SOURCE;
    currentKeys.add(`${source}|${f.key}`);
    const existing = await Finding.findOne({ investigationId: ctx.investigationId, source, rawReference: f.key }).select({ _id: 1 }).lean();
    const doc = await Finding.findOneAndUpdate(
      { investigationId: ctx.investigationId, source, rawReference: f.key },
      { $set: { entityId, category: f.category, severity: f.severity, title: f.title, source, sourceUrl: f.sourceUrl ?? "", confidence: f.confidence, rawReference: f.key }, $setOnInsert: { investigationId: ctx.investigationId, discoveredAt: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    if (!doc) continue;
    findingIdByKey.set(f.key, doc._id.toString());
    if (!existing && f.category === "breach") {
      await recordEvent(ctx.investigationId, "BREACH_FOUND", { scanId: ctx.scanId, findingId: doc._id.toString(), category: f.category, key: f.key });
    }
  }

  for (const [key, edgeIds] of edgeDocsByEvidenceKey.entries()) {
    const findingId = findingIdByKey.get(key);
    if (!findingId) continue;
    for (const edgeId of edgeIds) {
      await Edge.updateOne({ _id: edgeId }, { $addToSet: { evidenceIds: toObjectId(findingId) } });
    }
  }

  const ownedFindings = await Finding.find({ investigationId: ctx.investigationId, source: provider.findingSource }).select({ _id: 1, title: 1, rawReference: 1, source: 1 }).lean();
  const staleFindings = ownedFindings.filter((f: any) => !currentKeys.has(`${f.source}|${f.rawReference}`));
  for (const stale of staleFindings) {
    await Finding.deleteOne({ _id: stale._id, source: provider.findingSource });
    await recordEvent(ctx.investigationId, "FINDING_REMOVED", { scanId: ctx.scanId, findingId: stale._id.toString(), key: stale.rawReference, title: stale.title });
  }
};
