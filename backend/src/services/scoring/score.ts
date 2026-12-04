import {
  categorySensitivity,
  getBand,
  ScoreBand,
  scoreModelVersion,
  scoringConstants,
  scoringWeights,
  severityWeight,
} from "./scoring.config";

export interface ScoreInput {
  findings: any[];
  entities: any[];
  edges: any[];
  seedEntityId?: string | null;
  now: Date;
}

export interface Contribution {
  refType: "finding" | "entity";
  refId: string;
  label: string;
  points: number;
}

export interface ScoreComponent {
  key: "breach" | "linkability" | "sensitivity" | "visibility" | "recency";
  label: string;
  weight: number;
  value: number;
  weighted: number;
  contributions: Contribution[];
}

export interface ScoreConfidence {
  level: "low" | "medium" | "high";
  value: number;
  independentSources: number;
  limitedEvidence: boolean;
}

export interface ScoreResult {
  value: number;
  band: ScoreBand;
  modelVersion: string;
  confidence: ScoreConfidence;
  components: ScoreComponent[];
}

const clamp01 = (n: unknown): number => {
  const x = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
};

const clamp0100 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 100) return 100;
  return n;
};

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

const idOf = (v: any): string => {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && typeof v.toString === "function") return v.toString();
  return String(v);
};

const sevW = (severity: unknown): number => severityWeight[String(severity ?? "").toLowerCase()] ?? severityWeight.low;
const catS = (category: unknown): number => categorySensitivity[String(category ?? "").toLowerCase()] ?? categorySensitivity.other;

const confidenceLevel = (value: number): "low" | "medium" | "high" => {
  if (value < 0.6) return "low";
  if (value < 0.8) return "medium";
  return "high";
};

const mkComponent = (
  key: ScoreComponent["key"],
  label: string,
  weight: number,
  value: number,
  contributions: Contribution[]
): ScoreComponent => ({
  key,
  label,
  weight,
  value: clamp0100(value),
  weighted: clamp0100(value) * weight,
  contributions,
});

export const hasScoreChanged = (previousPayload: any, nextResult: Pick<ScoreResult, "value" | "components">): boolean => {
  if (!previousPayload) return true;
  const prevValue = Number(previousPayload.to ?? previousPayload.value);
  if (Number.isFinite(prevValue) && prevValue !== nextResult.value) return true;

  const prevComponents = previousPayload.components || {};
  for (const c of nextResult.components) {
    const prevRaw = prevComponents[c.key];
    const prev = typeof prevRaw === "number" ? prevRaw : Number(prevRaw?.value ?? prevRaw);
    if (!Number.isFinite(prev)) return true;
    if (round1(prev) !== round1(c.value)) return true;
  }
  return false;
};

export const computeScore = (input: ScoreInput): ScoreResult => {
  const findings = Array.isArray(input.findings) ? input.findings : [];
  const entities = Array.isArray(input.entities) ? input.entities : [];
  const edges = Array.isArray(input.edges) ? input.edges : [];
  const seedEntityId = input.seedEntityId ? idOf(input.seedEntityId) : "";
  const nowMs = input.now instanceof Date ? input.now.getTime() : NaN;
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : 0;

  // 1) breach
  const breachFindings = findings.filter((f) => String(f?.category ?? "").toLowerCase() === "breach");
  const breachWs = breachFindings.map((f) => {
    const conf = clamp01(f?.confidence);
    const w = sevW(f?.severity) * conf;
    return { f, conf, w };
  });
  const breachProd = breachWs.reduce((acc, x) => acc * (1 - x.w), 1);
  const breachValue = clamp0100(100 * (1 - breachProd));
  const breachWeighted = breachValue * scoringWeights.breach;
  const breachWSum = breachWs.reduce((s, x) => s + x.w, 0);
  const breachContribs: Contribution[] = breachWs.map((x) => ({
    refType: "finding",
    refId: idOf(x.f?._id ?? x.f?.id),
    label: String(x.f?.title ?? "Breach finding"),
    points: breachWSum > 0 ? (breachWeighted * x.w) / breachWSum : 0,
  }));

  // 2) linkability
  const identityTypes = new Set(["email", "username", "profile", "domain"]);
  const edgeMaxByEntity = new Map<string, number>();
  for (const e of edges) {
    const c = clamp01(e?.confidence);
    const from = idOf(e?.fromEntityId ?? e?.from);
    const to = idOf(e?.toEntityId ?? e?.to);
    if (from) edgeMaxByEntity.set(from, Math.max(edgeMaxByEntity.get(from) ?? 0, c));
    if (to) edgeMaxByEntity.set(to, Math.max(edgeMaxByEntity.get(to) ?? 0, c));
  }
  const linkTerms = entities
    .filter((e) => identityTypes.has(String(e?.type ?? "").toLowerCase()))
    .filter((e) => idOf(e?._id ?? e?.id) !== seedEntityId)
    .map((e) => {
      const id = idOf(e?._id ?? e?.id);
      const conf = clamp01(e?.confidence);
      const edgeMax = edgeMaxByEntity.get(id) ?? 0;
      const term = Math.min(conf, edgeMax);
      return { e, id, conf, term };
    });
  const S = linkTerms.reduce((s, x) => s + x.term, 0);
  const linkValue = clamp0100(100 * (1 - Math.exp(-scoringConstants.linkabilityK * S)));
  const linkWeighted = linkValue * scoringWeights.linkability;
  const linkContribs: Contribution[] = linkTerms.map((x) => ({
    refType: "entity",
    refId: x.id,
    label: String(x.e?.value ?? x.e?.type ?? "Identity entity"),
    points: S > 0 ? (linkWeighted * x.term) / S : 0,
  }));

  // 3) sensitivity (single worst exposure)
  let sensMax = 0;
  let sensFinding: any = null;
  let sensConf = 0;
  for (const f of findings) {
    const conf = clamp01(f?.confidence);
    const v = catS(f?.category) * conf;
    if (v > sensMax) {
      sensMax = v;
      sensFinding = f;
      sensConf = conf;
    }
  }
  const sensValue = clamp0100(sensMax * 100);
  const sensWeighted = sensValue * scoringWeights.sensitivity;
  const sensContribs: Contribution[] = sensFinding
    ? [{ refType: "finding", refId: idOf(sensFinding?._id ?? sensFinding?.id), label: String(sensFinding?.title ?? "Sensitive finding"), points: sensWeighted }]
    : [];

  // 4) visibility
  const visEntities = entities.filter((e) => {
    const t = String(e?.type ?? "").toLowerCase();
    return t === "profile" || t === "domain";
  }).map((e) => ({ e, id: idOf(e?._id ?? e?.id), conf: clamp01(e?.confidence) }));
  const visSum = visEntities.reduce((s, x) => s + x.conf, 0);
  const visValue = clamp0100(100 * Math.min(1, visSum / scoringConstants.visibilitySaturation));
  const visWeighted = visValue * scoringWeights.visibility;
  const visContribs: Contribution[] = visEntities.map((x) => ({
    refType: "entity",
    refId: x.id,
    label: String(x.e?.value ?? x.e?.type ?? "Visible entity"),
    points: visSum > 0 ? (visWeighted * x.conf) / visSum : 0,
  }));

  // 5) recency
  let recMax = 0;
  let recFinding: any = null;
  let recConf = 0;
  for (const f of findings) {
    const conf = clamp01(f?.confidence);
    const dRaw = f?.discoveredAt instanceof Date ? f.discoveredAt : new Date(f?.discoveredAt ?? safeNowMs);
    const dMs = dRaw.getTime();
    const ageDays = Number.isFinite(dMs) ? Math.max(0, (safeNowMs - dMs) / (24 * 60 * 60 * 1000)) : 0;
    const decay = Math.pow(0.5, ageDays / scoringConstants.recencyHalfLifeDays);
    const v = 100 * decay;
    if (v > recMax) {
      recMax = v;
      recFinding = f;
      recConf = conf;
    }
  }
  const recValue = clamp0100(findings.length > 0 ? recMax : 0);
  const recWeighted = recValue * scoringWeights.recency;
  const recContribs: Contribution[] = recFinding
    ? [{ refType: "finding", refId: idOf(recFinding?._id ?? recFinding?.id), label: String(recFinding?.title ?? "Recent finding"), points: recWeighted }]
    : [];

  const components = [
    mkComponent("breach", "Breach exposure", scoringWeights.breach, breachValue, breachContribs),
    mkComponent("linkability", "Identity linkability", scoringWeights.linkability, linkValue, linkContribs),
    mkComponent("sensitivity", "Sensitivity", scoringWeights.sensitivity, sensValue, sensContribs),
    mkComponent("visibility", "Public visibility", scoringWeights.visibility, visValue, visContribs),
    mkComponent("recency", "Recency", scoringWeights.recency, recValue, recContribs),
  ].map((c) => ({
    ...c,
    value: round6(c.value),
    weighted: round6(c.weighted),
    contributions: c.contributions.map((ct) => ({ ...ct, points: round6(ct.points) })),
  }));

  const unroundedScore = components.reduce((s, c) => s + c.weighted, 0);
  const finalScore = Math.max(0, Math.min(100, Math.round(unroundedScore)));

  // confidence: contribution-weighted mean of confidences involved
  let confNum = 0;
  let confDen = 0;
  for (const x of breachWs) { confNum += x.conf * x.w; confDen += x.w; }
  for (const x of linkTerms) { confNum += x.conf * x.term; confDen += x.term; }
  if (sensFinding) { const w = sensMax; confNum += sensConf * w; confDen += w; }
  for (const x of visEntities) { confNum += x.conf * x.conf; confDen += x.conf; }
  if (recFinding) { const w = recValue / 100; confNum += recConf * w; confDen += w; }
  const confValue = confDen > 0 ? clamp01(confNum / confDen) : 0;
  const independentSources = new Set(findings.map((f) => String(f?.source ?? "")).filter((s) => s.length > 0)).size;

  const result: ScoreResult = {
    value: finalScore,
    band: getBand(finalScore),
    modelVersion: scoreModelVersion,
    confidence: {
      level: confidenceLevel(confValue),
      value: round6(confValue),
      independentSources,
      limitedEvidence: independentSources < 2,
    },
    components,
  };

  // guard: no NaN/Infinity
  const assertFinite = (n: number) => Number.isFinite(n);
  if (!assertFinite(result.value) || !assertFinite(result.confidence.value) || result.components.some((c) => !assertFinite(c.value) || !assertFinite(c.weighted) || c.contributions.some((ct) => !assertFinite(ct.points)))) {
    throw new Error("computeScore produced non-finite output");
  }
  return result;
};
