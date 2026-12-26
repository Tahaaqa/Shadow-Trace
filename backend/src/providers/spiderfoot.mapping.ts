import { createHash } from "node:crypto";
import { normalizeValue } from "../services/graph.service";
import { ProviderEdge, ProviderEntity, ProviderFinding, ProviderResult, ScanInputType } from "./provider";

/**
 * Maps SpiderFoot /scaneventresults rows to ShadowTrace entities, edges and findings.
 *
 * Row layout (sfwebui.py scaneventresults, verified at commit 0f815a2):
 *   [lastSeen, data, sourceData, module, confidence, visibility, risk, hash, fp, parentFp, type]
 * data and sourceData arrive HTML-escaped.
 *
 * Event type names below were verified against the running service's /eventtypes.
 * Anything not in an allow-list is ignored and only counted.
 */

export const MAX_TEXT = 200;
export const MAX_ENTITIES = 500;
export const MAX_FINDINGS = 500;

/** SpiderFoot type -> ShadowTrace entity type */
export const ENTITY_TYPES: Readonly<Record<string, string>> = {
  EMAILADDR: "email",
  INTERNET_NAME: "domain",
  DOMAIN_NAME: "domain",
  IP_ADDRESS: "ip",
  IPV6_ADDRESS: "ip",
  USERNAME: "username",
};

/** profile entity + "exposure" finding (http/https URL required) */
export const PROFILE_TYPES: ReadonlySet<string> = new Set(["ACCOUNT_EXTERNAL_OWNED", "SOCIAL_MEDIA"]);

/** "breach" finding */
export const BREACH_TYPES: ReadonlySet<string> = new Set([
  "EMAILADDR_COMPROMISED",
  "ACCOUNT_EXTERNAL_OWNED_COMPROMISED",
  "LEAKSITE_URL",
]);

/** "infrastructure" finding: every MALICIOUS_*, BLACKLISTED_* and VULNERABILITY_* type in /eventtypes. */
export const INFRASTRUCTURE_TYPES: ReadonlySet<string> = new Set([
  "BLACKLISTED_AFFILIATE_INTERNET_NAME",
  "BLACKLISTED_AFFILIATE_IPADDR",
  "BLACKLISTED_COHOST",
  "BLACKLISTED_INTERNET_NAME",
  "BLACKLISTED_IPADDR",
  "BLACKLISTED_NETBLOCK",
  "BLACKLISTED_SUBNET",
  "MALICIOUS_AFFILIATE_INTERNET_NAME",
  "MALICIOUS_AFFILIATE_IPADDR",
  "MALICIOUS_ASN",
  "MALICIOUS_BITCOIN_ADDRESS",
  "MALICIOUS_COHOST",
  "MALICIOUS_EMAILADDR",
  "MALICIOUS_INTERNET_NAME",
  "MALICIOUS_IPADDR",
  "MALICIOUS_NETBLOCK",
  "MALICIOUS_PHONE_NUMBER",
  "MALICIOUS_SUBNET",
  "VULNERABILITY_CVE_CRITICAL",
  "VULNERABILITY_CVE_HIGH",
  "VULNERABILITY_CVE_LOW",
  "VULNERABILITY_CVE_MEDIUM",
  "VULNERABILITY_DISCLOSURE",
  "VULNERABILITY_GENERAL",
]);

/** Never stored, even if a future allow-list change would match them. */
export const NEVER_STORE: ReadonlySet<string> = new Set([
  "PASSWORD_COMPROMISED",
  "HASH_COMPROMISED",
  "HUMAN_NAME",
  "PHYSICAL_ADDRESS",
  "PHONE_NUMBER",
]);

export interface MappingStats {
  rows: number;
  mapped: number;
  dropped: number; // NEVER_STORE types
  unknown: number; // types outside every allow-list
  invalid: number; // allowed type but unusable value (bad URL, empty, false positive)
  capped: number; // skipped because of the 500 limits
  unknownTypes: Record<string, number>;
}

const ENTITIES = { email: true, domain: true, ip: true, username: true };

const HTML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", "#x27": "'", "#x2F": "/", "#47": "/" };

export const unescapeHtml = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|apos|#39|#x27|#x2F|#47);/gi, (_m, name: string) => HTML_ENTITIES[name] ?? HTML_ENTITIES[name.toLowerCase()] ?? _m);

/** Removes markup, collapses whitespace and truncates to 200 characters. */
export const cleanText = (s: string): string => {
  const noTags = s.replace(/<[^>]*>/g, " ").replace(/[<>]/g, " ");
  // eslint-disable-next-line no-control-regex
  const noControl = noTags.replace(/[\u0000-\u001f\u007f]/g, " ");
  return noControl.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
};

/** http/https URL only (normalised), else null. */
export const safeHttpUrl = (value: string): string | null => {
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    const s = u.toString();
    return s.length <= 2048 ? s : null;
  } catch {
    return null;
  }
};

const sfUrl = (raw: string): string | null => {
  const m = /<SFURL>([\s\S]*?)<\/SFURL>/i.exec(raw);
  return m ? safeHttpUrl(m[1]) : null;
};

/** Label part of "Site (Category: x)\n<SFURL>..</SFURL>" or "Twitter: <SFURL>..</SFURL>". */
const labelBeforeUrl = (raw: string): string => cleanText(raw.replace(/<SFURL>[\s\S]*?<\/SFURL>/gi, " ").replace(/:\s*$/, ""));

const riskToSeverity = (risk: number): string => {
  if (risk >= 75) return "critical";
  if (risk >= 50) return "high";
  if (risk >= 25) return "medium";
  return "low";
};

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

const safeModule = (m: unknown): string => (typeof m === "string" && /^[a-z0-9_]{1,64}$/.test(m) ? m : "unknown");

const stableKey = (type: string, module: string, value: string): string =>
  `sf:${createHash("sha256").update(`${type}|${module}|${value}`).digest("hex")}`;

const ref = (type: string, value: string): string => `${type}:${normalizeValue(type, value)}`;

const TYPE_LABELS: Record<string, string> = {
  EMAILADDR_COMPROMISED: "Email address found in breach data",
  ACCOUNT_EXTERNAL_OWNED_COMPROMISED: "Account found in breach data",
  LEAKSITE_URL: "Mentioned on a leak site",
};

const infraLabel = (type: string): string =>
  type
    .toLowerCase()
    .split("_")
    .map((w) => (w === "ipaddr" ? "IP address" : w === "cve" ? "CVE" : w === "asn" ? "ASN" : w))
    .join(" ")
    .replace(/^./, (c) => c.toUpperCase());

interface Row {
  data: string; // unescaped, raw (may contain <SFURL>)
  sourceData: string;
  module: string;
  confidence: number;
  risk: number;
  fp: boolean;
  type: string;
}

const toRow = (r: unknown): Row | null => {
  if (!Array.isArray(r) || r.length < 11) return null;
  const type = r[10];
  const data = r[1];
  if (typeof type !== "string" || typeof data !== "string") return null;
  return {
    data: unescapeHtml(data),
    sourceData: typeof r[2] === "string" ? unescapeHtml(r[2]) : "",
    module: safeModule(r[3]),
    confidence: clamp01(num(r[4], 100) / 100),
    risk: Math.max(0, num(r[6], 0)),
    fp: num(r[8], 0) === 1,
    type,
  };
};

export interface MapInput {
  rows: unknown;
  seed: { type: ScanInputType; value: string };
}

export const mapSpiderFootEvents = (input: MapInput): { result: ProviderResult; stats: MappingStats } => {
  const stats: MappingStats = { rows: 0, mapped: 0, dropped: 0, unknown: 0, invalid: 0, capped: 0, unknownTypes: {} };
  const entities = new Map<string, ProviderEntity>();
  const findings = new Map<string, ProviderFinding>();
  const edges = new Map<string, ProviderEdge>();
  /** unescaped raw event data -> entity ref of that event (for parent lookup) */
  const refByData = new Map<string, string>();
  const pendingEdges: Array<{ childRef: string; parentData: string; confidence: number }> = [];

  const seedRef = ref(input.seed.type, input.seed.value);
  entities.set(seedRef, { type: input.seed.type, value: normalizeValue(input.seed.type, input.seed.value), confidence: 1 });

  const addEntity = (type: string, value: string, confidence: number): string | null => {
    const r = ref(type, value);
    const existing = entities.get(r);
    if (existing) {
      existing.confidence = Math.max(existing.confidence, confidence);
      return r;
    }
    if (entities.size >= MAX_ENTITIES) {
      stats.capped++;
      return null;
    }
    entities.set(r, { type, value, confidence });
    return r;
  };

  const addFinding = (f: ProviderFinding): boolean => {
    if (findings.has(f.key)) return true;
    if (findings.size >= MAX_FINDINGS) {
      stats.capped++;
      return false;
    }
    findings.set(f.key, f);
    return true;
  };

  const rows = Array.isArray(input.rows) ? input.rows : [];
  for (const raw of rows) {
    stats.rows++;
    const row = toRow(raw);
    if (!row) {
      stats.invalid++;
      continue;
    }
    const { type } = row;
    if (NEVER_STORE.has(type)) {
      stats.dropped++;
      continue;
    }
    const known = type in ENTITY_TYPES || PROFILE_TYPES.has(type) || BREACH_TYPES.has(type) || INFRASTRUCTURE_TYPES.has(type);
    if (!known) {
      stats.unknown++;
      stats.unknownTypes[type] = (stats.unknownTypes[type] ?? 0) + 1;
      continue;
    }
    if (row.fp) {
      stats.invalid++;
      continue;
    }
    const severity = riskToSeverity(row.risk);
    const source = `spiderfoot:${row.module}`;
    let eventRef: string | null = null;

    if (type in ENTITY_TYPES) {
      const eType = ENTITY_TYPES[type] as keyof typeof ENTITIES;
      const value = cleanText(row.data).replace(/^"|"$/g, "");
      if (!value || (eType === "email" && !/^[^\s@]+@[^\s@]+$/.test(value))) {
        stats.invalid++;
        continue;
      }
      eventRef = addEntity(eType, value, row.confidence);
    } else if (PROFILE_TYPES.has(type)) {
      const url = sfUrl(row.data) ?? safeHttpUrl(cleanText(row.data));
      if (!url) {
        stats.invalid++;
        continue;
      }
      eventRef = addEntity("profile", url, row.confidence);
      if (eventRef) {
        const label = labelBeforeUrl(row.data) || new URL(url).hostname;
        addFinding({
          entityRef: eventRef,
          category: "exposure",
          severity,
          title: cleanText(`Public account: ${label}`),
          sourceUrl: url,
          confidence: row.confidence,
          key: stableKey(type, row.module, normalizeValue("profile", url)),
          source,
        });
      }
    } else if (BREACH_TYPES.has(type)) {
      let entityRef = seedRef;
      let detail = cleanText(row.data);
      let url: string | null = null;
      if (type === "EMAILADDR_COMPROMISED") {
        // "user@example.com [Breach name]"
        const m = /^\s*([^\s@\[]+@[^\s@\[]+)\s*\[([^\]]*)\]\s*$/.exec(row.data);
        if (m) {
          entityRef = addEntity("email", cleanText(m[1]), row.confidence) ?? seedRef;
          detail = cleanText(m[2]);
        }
      } else if (type === "LEAKSITE_URL") {
        url = sfUrl(row.data) ?? safeHttpUrl(cleanText(row.data));
        if (!url) {
          stats.invalid++;
          continue;
        }
        detail = new URL(url).hostname;
      }
      if (!detail) {
        stats.invalid++;
        continue;
      }
      eventRef = entityRef;
      addFinding({
        entityRef,
        category: "breach",
        severity,
        title: cleanText(`${TYPE_LABELS[type]}: ${detail}`),
        ...(url ? { sourceUrl: url } : {}),
        confidence: row.confidence,
        key: stableKey(type, row.module, detail.toLowerCase()),
        source,
      });
    } else {
      // infrastructure: attach to the parent entity when it was mapped, else to the seed
      const detail = labelBeforeUrl(row.data);
      if (!detail) {
        stats.invalid++;
        continue;
      }
      const url = sfUrl(row.data);
      const entityRef = refByData.get(row.sourceData.trim()) ?? seedRef;
      addFinding({
        entityRef,
        category: "infrastructure",
        severity,
        title: cleanText(`${infraLabel(type)}: ${detail}`),
        ...(url ? { sourceUrl: url } : {}),
        confidence: row.confidence,
        key: stableKey(type, row.module, detail.toLowerCase()),
        source,
      });
      stats.mapped++;
      continue;
    }

    stats.mapped++;
    if (eventRef) {
      refByData.set(row.data.trim(), eventRef);
      pendingEdges.push({ childRef: eventRef, parentData: row.sourceData.trim(), confidence: row.confidence });
    }
  }

  // edges child -> parent when the parent event was mapped, else child -> seed
  for (const e of pendingEdges) {
    const parentRef = refByData.get(e.parentData) ?? seedRef;
    if (parentRef === e.childRef) continue;
    const key = `${e.childRef}|${parentRef}`;
    if (edges.has(key)) continue;
    edges.set(key, { fromRef: e.childRef, toRef: parentRef, relationship: "DISCOVERED_FROM", confidence: e.confidence });
  }

  return {
    result: { entities: Array.from(entities.values()), edges: Array.from(edges.values()), findings: Array.from(findings.values()) },
    stats,
  };
};
