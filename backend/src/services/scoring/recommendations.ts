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

const hostFromUrl = (url: unknown): string | null => {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname;
  } catch {
    return null;
  }
};

export const generateRecommendations = (input: Pick<ScoreInput, "findings" | "entities" | "edges" | "seedEntityId">): Recommendation[] => {
  const findings = Array.isArray(input.findings) ? input.findings : [];
  const entities = Array.isArray(input.entities) ? input.entities : [];
  const entityById = new Map<string, any>(entities.map((e) => [idOf(e?._id ?? e?.id), e]));
  const seedId = input.seedEntityId ? idOf(input.seedEntityId) : "";
  const seed = seedId ? entityById.get(seedId) : undefined;
  const seedUsername = seed && String(seed.type).toLowerCase() === "username" ? String(seed.normalizedValue ?? seed.value ?? "").toLowerCase() : null;

  const validFindingId = (id: string) => findings.some((f) => idOf(f?._id ?? f?.id) === id);
  const validEntityId = (id: string) => entityById.has(id);

  const out: Recommendation[] = [];
  const push = (r: Recommendation) => {
    const findingIds = r.findingIds.filter(validFindingId);
    const entityIds = r.entityIds.filter(validEntityId);
    if (r.findingIds.length !== findingIds.length || r.entityIds.length !== entityIds.length) return;
    out.push({ ...r, findingIds, entityIds });
  };

  for (const f of findings) {
    const fid = idOf(f?._id ?? f?.id);
    const eid = idOf(f?.entityId);
    const category = String(f?.category ?? "").toLowerCase();
    const severity = sev(f?.severity);
    const entity = entityById.get(eid);
    const entityType = String(entity?.type ?? "").toLowerCase();

    if (category === "breach" && isHighOrCritical(severity)) {
      push({
        id: `breach-credential-reset:${fid}`,
        ruleId: "breach-credential-reset",
        title: "Reset breached credentials and enable MFA",
        description: "Change the password of the affected account and every account that reuses it, then enable multi-factor authentication.",
        priority: "high",
        findingIds: [fid],
        entityIds: eid ? [eid] : [],
      });
    }
    if (category === "breach") {
      push({
        id: `breach-phishing-watch:${fid}`,
        ruleId: "breach-phishing-watch",
        title: "Watch for phishing using breached details",
        description: "Monitor for phishing messages that reference the breached details and avoid sharing verification codes.",
        priority: "medium",
        findingIds: [fid],
        entityIds: eid ? [eid] : [],
      });
    }
    if (category === "exposure") {
      const host = hostFromUrl(f?.sourceUrl);
      if (entityType === "profile") {
        push({
          id: `exposure-profile-privacy:${fid}`,
          ruleId: "exposure-profile-privacy",
          title: "Review profile privacy or remove exposed profile",
          description: host
            ? `Review the privacy settings of that profile or remove it. Exposed on: ${host}.`
            : "Review the privacy settings of that profile or remove it.",
          priority: isMedOrHigher(severity) ? "medium" : "low",
          findingIds: [fid],
          entityIds: eid ? [eid] : [],
        });
      } else if (entityType === "domain") {
        push({
          id: `exposure-domain-privacy:${fid}`,
          ruleId: "exposure-domain-privacy",
          title: "Review domain privacy and DNS exposure",
          description: "Review WHOIS privacy and exposed DNS records for the affected domain.",
          priority: isMedOrHigher(severity) ? "medium" : "low",
          findingIds: [fid],
          entityIds: eid ? [eid] : [],
        });
      } else {
        push({
          id: `exposure-reduce-visibility:${fid}`,
          ruleId: "exposure-reduce-visibility",
          title: "Reduce public visibility of exposed item",
          description: "Reduce what is publicly visible about that item and remove unnecessary public exposure.",
          priority: isMedOrHigher(severity) ? "medium" : "low",
          findingIds: [fid],
          entityIds: eid ? [eid] : [],
        });
      }
    }
    if (category === "infrastructure") {
      push({
        id: `infrastructure-reputation-check:${fid}`,
        ruleId: "infrastructure-reputation-check",
        title: "Check exposed host or IP reputation and necessity",
        description: "Check the reputation and necessity of the exposed host or IP, and remove exposure if it is not required.",
        priority: isMedOrHigher(severity) ? "medium" : "low",
        findingIds: [fid],
        entityIds: eid ? [eid] : [],
      });
    }
  }

  if (seedUsername) {
    const shared = entities.filter((e) => String(e.type).toLowerCase() === "profile" && String(e.normalizedValue ?? e.value ?? "").toLowerCase().includes(seedUsername));
    // spec: 3 or more profile entities sharing the seed's username
    const profileEntities = entities.filter((e) => String(e.type).toLowerCase() === "profile");
    const sameUsernameProfiles = profileEntities.filter((e) => {
      const v = String(e.normalizedValue ?? e.value ?? "").toLowerCase();
      return v.includes(seedUsername);
    });
    if (sameUsernameProfiles.length >= 3) {
      const ids = sameUsernameProfiles.map((e) => idOf(e._id ?? e.id)).filter(validEntityId).sort();
      push({
        id: `username-reuse:${seedId || "seed"}`,
        ruleId: "username-reuse",
        title: "Use different usernames across platforms",
        description: "Multiple public profiles share the same username. Use different usernames on different platforms to reduce linkability.",
        priority: "medium",
        findingIds: [],
        entityIds: ids,
      });
    }
  }

  const priorityRank: Record<RecommendationPriority, number> = { high: 0, medium: 1, low: 2 };
  const dedup = new Map<string, Recommendation>();
  for (const r of out) if (!dedup.has(r.id)) dedup.set(r.id, r);
  return Array.from(dedup.values())
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.id.localeCompare(b.id))
    .slice(0, 20);
};
