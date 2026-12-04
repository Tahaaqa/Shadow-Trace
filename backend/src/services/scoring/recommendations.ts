import { ScoreInput } from "./score";

export type RecommendationPriority = "high" | "medium" | "low";

export interface Recommendation {
  id: string;
  ruleId: string;
  title: string;
  description: string;
  priority: RecommendationPriority;
  findingIds: string[];
  entityIds: string[];
  affectedCount: number;
}

const idOf = (v: any): string => {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && typeof v.toString === "function") return v.toString();
  return String(v);
};

const sev = (v: unknown): string => String(v ?? "").toLowerCase();
const isHighOrCritical = (s: string) => s === "high" || s === "critical";
const isMedOrHigher = (s: string) => s === "medium" || s === "high" || s === "critical";
const priorityRank: Record<RecommendationPriority, number> = { high: 0, medium: 1, low: 2 };

const hostFromUrl = (url: unknown): string | null => {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
};

const formatHostSentence = (hosts: string[]): string => {
  const distinct = Array.from(new Set(hosts.filter((h) => h.length > 0))).sort();
  if (distinct.length === 0) return "";
  const shown = distinct.slice(0, 3);
  const remaining = distinct.length - shown.length;
  const base = `Affected hosts: ${shown.join(", ")}`;
  return remaining > 0 ? `${base}, and ${remaining} more.` : `${base}.`;
};

type RuleDef = {
  ruleId: string;
  title: string;
  baseDescription: string;
  includeHosts: boolean;
};

const RULES: Record<string, RuleDef> = {
  "breach-credential-reset": {
    ruleId: "breach-credential-reset",
    title: "Reset breached credentials and enable MFA",
    baseDescription: "Change the password of the affected account and every account that reuses it, then enable multi-factor authentication.",
    includeHosts: false,
  },
  "breach-phishing-watch": {
    ruleId: "breach-phishing-watch",
    title: "Watch for phishing using breached details",
    baseDescription: "Monitor for phishing messages that reference the breached details and avoid sharing verification codes.",
    includeHosts: false,
  },
  "exposure-profile-privacy": {
    ruleId: "exposure-profile-privacy",
    title: "Review profile privacy or remove exposed profile",
    baseDescription: "Review the privacy settings of that profile or remove it.",
    includeHosts: true,
  },
  "exposure-domain-privacy": {
    ruleId: "exposure-domain-privacy",
    title: "Review domain privacy and DNS exposure",
    baseDescription: "Review WHOIS privacy and exposed DNS records for the affected domain.",
    includeHosts: true,
  },
  "exposure-reduce-visibility": {
    ruleId: "exposure-reduce-visibility",
    title: "Reduce public visibility of exposed item",
    baseDescription: "Reduce what is publicly visible about that item and remove unnecessary public exposure.",
    includeHosts: true,
  },
  "infrastructure-reputation-check": {
    ruleId: "infrastructure-reputation-check",
    title: "Check exposed host or IP reputation and necessity",
    baseDescription: "Check the reputation and necessity of the exposed host or IP, and remove exposure if it is not required.",
    includeHosts: true,
  },
  "username-reuse": {
    ruleId: "username-reuse",
    title: "Use different usernames across platforms",
    baseDescription: "Multiple public profiles share the same username. Use different usernames on different platforms to reduce linkability.",
    includeHosts: false,
  },
};

interface Candidate {
  ruleId: string;
  priority: RecommendationPriority;
  findingIds: string[];
  entityIds: string[];
  host?: string | null;
}

export const generateRecommendations = (input: Pick<ScoreInput, "findings" | "entities" | "edges" | "seedEntityId">): Recommendation[] => {
  const findings = Array.isArray(input.findings) ? input.findings : [];
  const entities = Array.isArray(input.entities) ? input.entities : [];
  const entityById = new Map<string, any>(entities.map((e) => [idOf(e?._id ?? e?.id), e]));
  const seedId = input.seedEntityId ? idOf(input.seedEntityId) : "";
  const seed = seedId ? entityById.get(seedId) : undefined;
  const seedUsername = seed && String(seed.type).toLowerCase() === "username" ? String(seed.normalizedValue ?? seed.value ?? "").toLowerCase() : null;

  const validFindingId = (id: string) => findings.some((f) => idOf(f?._id ?? f?.id) === id);
  const validEntityId = (id: string) => entityById.has(id);

  const candidates: Candidate[] = [];
  const push = (c: Candidate) => {
    const findingIds = c.findingIds.filter(validFindingId);
    const entityIds = c.entityIds.filter(validEntityId);
    if (c.findingIds.length !== findingIds.length || c.entityIds.length !== entityIds.length) return;
    candidates.push({ ...c, findingIds, entityIds });
  };

  for (const f of findings) {
    const fid = idOf(f?._id ?? f?.id);
    const eid = idOf(f?.entityId);
    const category = String(f?.category ?? "").toLowerCase();
    const severity = sev(f?.severity);
    const entity = entityById.get(eid);
    const entityType = String(entity?.type ?? "").toLowerCase();
    const host = hostFromUrl(f?.sourceUrl);

    if (category === "breach" && isHighOrCritical(severity)) {
      push({ ruleId: "breach-credential-reset", priority: "high", findingIds: [fid], entityIds: eid ? [eid] : [] });
    }
    if (category === "breach") {
      push({ ruleId: "breach-phishing-watch", priority: "medium", findingIds: [fid], entityIds: eid ? [eid] : [] });
    }
    if (category === "exposure") {
      const priority: RecommendationPriority = isMedOrHigher(severity) ? "medium" : "low";
      if (entityType === "profile") {
        push({ ruleId: "exposure-profile-privacy", priority, findingIds: [fid], entityIds: eid ? [eid] : [], host });
      } else if (entityType === "domain") {
        push({ ruleId: "exposure-domain-privacy", priority, findingIds: [fid], entityIds: eid ? [eid] : [], host });
      } else {
        push({ ruleId: "exposure-reduce-visibility", priority, findingIds: [fid], entityIds: eid ? [eid] : [], host });
      }
    }
    if (category === "infrastructure") {
      push({
        ruleId: "infrastructure-reputation-check",
        priority: isMedOrHigher(severity) ? "medium" : "low",
        findingIds: [fid],
        entityIds: eid ? [eid] : [],
        host,
      });
    }
  }

  if (seedUsername) {
    const profileEntities = entities.filter((e) => String(e.type).toLowerCase() === "profile");
    const sameUsernameProfiles = profileEntities.filter((e) => {
      const v = String(e.normalizedValue ?? e.value ?? "").toLowerCase();
      return v.includes(seedUsername);
    });
    if (sameUsernameProfiles.length >= 3) {
      const ids = sameUsernameProfiles.map((e) => idOf(e._id ?? e.id)).filter(validEntityId);
      push({ ruleId: "username-reuse", priority: "medium", findingIds: [], entityIds: ids });
    }
  }

  const grouped = new Map<string, { priority: RecommendationPriority; findingIds: Set<string>; entityIds: Set<string>; hosts: Set<string> }>();
  for (const c of candidates) {
    const g = grouped.get(c.ruleId) ?? { priority: c.priority, findingIds: new Set<string>(), entityIds: new Set<string>(), hosts: new Set<string>() };
    if (priorityRank[c.priority] < priorityRank[g.priority]) g.priority = c.priority;
    for (const id of c.findingIds) g.findingIds.add(id);
    for (const id of c.entityIds) g.entityIds.add(id);
    if (c.host) g.hosts.add(c.host);
    grouped.set(c.ruleId, g);
  }

  const out: Recommendation[] = [];
  for (const [ruleId, g] of grouped.entries()) {
    const def = RULES[ruleId];
    if (!def) continue;
    const findingIds = Array.from(g.findingIds).sort();
    const entityIds = Array.from(g.entityIds).sort();
    const hostSentence = def.includeHosts ? formatHostSentence(Array.from(g.hosts)) : "";
    const description = hostSentence ? `${def.baseDescription} ${hostSentence}` : def.baseDescription;
    out.push({
      id: ruleId,
      ruleId,
      title: def.title,
      description,
      priority: g.priority,
      findingIds,
      entityIds,
      affectedCount: findingIds.length + entityIds.length,
    });
  }

  return out
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.id.localeCompare(b.id))
    .slice(0, 20);
};
