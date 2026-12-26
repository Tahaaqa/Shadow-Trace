import { Request, Response } from "express";
import mongoose from "mongoose";
import { KNOWN_PROVIDERS, env } from "../config/env";
import { Edge, Entity, Event, Finding, Investigation, Scan } from "../models";
import { computeScore } from "../services/scoring/score";
import { generateRecommendations } from "../services/scoring/recommendations";
import { normalizeValue } from "../services/graph.service";
import { getBand } from "../services/scoring/scoring.config";
import { writeAuditLog } from "../utils/audit";
import { reportExportSchema } from "../validators/report.validators";

const isHttpUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
};

const COVERAGE_STATUS: Record<string, "completed" | "failed" | "skipped"> = {
  PROVIDER_COMPLETED: "completed",
  PROVIDER_FAILED: "failed",
  PROVIDER_SKIPPED: "skipped",
};

/** Sources checked by the latest scan, from its PROVIDER_* events. */
const latestCoverage = async (investigationId: string) => {
  const latest = await Scan.findOne({ investigationId }).sort({ startedAt: -1, _id: -1 }).select({ _id: 1 }).lean();
  if (!latest) return [];
  const events = await Event.find({
    investigationId,
    type: { $in: Object.keys(COVERAGE_STATUS) },
    "payload.scanId": latest._id.toString(),
  }).sort({ createdAt: 1, _id: 1 }).limit(20).lean();
  return events
    .filter((e: any) => (KNOWN_PROVIDERS as readonly string[]).includes(String(e.payload?.provider)))
    .map((e: any) => ({ provider: String(e.payload.provider), status: COVERAGE_STATUS[e.type], at: e.createdAt }));
};

export const getInvestigationReport = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id }).lean();
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const [findingsRaw, entitiesRaw, edgesRaw, scoreEvents, coverage] = await Promise.all([
    Finding.find({ investigationId: id }).sort({ discoveredAt: -1, _id: -1 }).limit(501).lean(),
    Entity.find({ investigationId: id }).sort({ confidence: -1, _id: 1 }).limit(1001).lean(),
    Edge.find({ investigationId: id }).sort({ confidence: -1, _id: 1 }).limit(3001).lean(),
    Event.find({ investigationId: id, type: "SCORE_CHANGED" }).sort({ createdAt: -1, _id: -1 }).limit(10).lean(),
    latestCoverage(id),
  ]);

  const truncated = findingsRaw.length > 500 || entitiesRaw.length > 1000 || edgesRaw.length > 3000;
  const findings = findingsRaw.slice(0, 500);
  const entities = entitiesRaw.slice(0, 1000);
  const edges = edgesRaw.slice(0, 3000);

  const normalizedSeed = normalizeValue(String(investigation.inputType), String(investigation.inputValue));
  const seed = entities.find((e: any) => e.type === investigation.inputType && e.normalizedValue === normalizedSeed);
  const seedEntityId = seed?._id?.toString() ?? null;

  const now = new Date();
  const score = computeScore({ findings, entities, edges, seedEntityId, now });
  const recommendations = generateRecommendations({ findings, entities, edges, seedEntityId });

  const mostRecent = scoreEvents[0] as any;
  const previous = mostRecent && mostRecent.payload?.from !== null && mostRecent.payload?.from !== undefined
    ? { value: mostRecent.payload.from, band: mostRecent.payload.bandFrom, at: mostRecent.createdAt }
    : null;
  const delta = mostRecent ? (mostRecent.payload?.delta ?? null) : null;
  const history = scoreEvents.map((e: any) => ({ at: e.createdAt, from: e.payload?.from ?? null, to: e.payload?.to ?? null }));

  const sevRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const reportFindings = [...findings]
    .sort((a: any, b: any) => (sevRank[String(a.severity).toLowerCase()] ?? 4) - (sevRank[String(b.severity).toLowerCase()] ?? 4) || (Number(b.confidence) - Number(a.confidence)) || String(a._id).localeCompare(String(b._id)))
    .slice(0, 100)
    .map((f: any) => ({
      id: f._id.toString(),
      entityId: f.entityId?.toString?.() ?? String(f.entityId),
      category: f.category,
      severity: f.severity,
      title: f.title,
      source: f.source,
      sourceUrl: isHttpUrl(f.sourceUrl),
      confidence: f.confidence,
      discoveredAt: f.discoveredAt,
    }));

  res.status(200).json({
    investigationId: id,
    generatedAt: now.toISOString(),
    modelVersion: score.modelVersion,
    mode: env.scanProviders.length === 1 && env.scanProviders[0] === "synthetic" ? "synthetic" : env.scanProviders.join(","),
    disclaimer: "Estimated, probabilistic exposure for educational use. Findings are not facts about a real person.",
    score: {
      value: score.value,
      band: score.band,
      confidence: score.confidence,
      components: score.components,
    },
    previous,
    delta,
    history,
    findings: reportFindings,
    recommendations,
    coverage,
    truncated,
  });
};

/** Records that the owner exported (printed) the report. Writes no report data; returns 204. */
export const exportInvestigationReport = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id }).select({ _id: 1 }).lean();
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const parsed = reportExportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }

  await writeAuditLog("REPORT_EXPORTED", req, {
    userId: req.user!.id,
    meta: { investigationId: investigation._id.toString(), format: parsed.data.format },
  });
  res.status(204).end();
};
