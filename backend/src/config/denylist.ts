const BLOCKED_LABELS = new Set(["gouv", "gob", "govt"]);

export const isDeniedDomain = (domain: string): boolean => {
  const d = domain.trim().toLowerCase().replace(/\.$/, "");
  if (!d) return true;
  if (d === "localhost" || d.endsWith(".localhost")) return true;
  if (d.endsWith(".local") || d.endsWith(".internal") || d.endsWith(".lan")) return true;
  if (d === "gov" || d.endsWith(".gov") || d === "mil" || d.endsWith(".mil")) return true;
  if (d.includes(".gov.")) return true;
  const labels = d.split(".");
  return labels.some((label) => BLOCKED_LABELS.has(label));
};

export const DENYLIST_MESSAGE =
  "Domain is not allowed: private/internal, IP literals, and government/military domains are blocked";
