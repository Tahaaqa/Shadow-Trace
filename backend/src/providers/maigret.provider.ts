import { env } from "../config/env";
import { normalizeValue } from "../services/graph.service";
import { cleanText, safeHttpUrl } from "./spiderfoot.mapping";
import { ProviderContext, ProviderEdge, ProviderEntity, ProviderError, ProviderFinding, ProviderResult, ScanInputType, ScanProvider } from "./provider";

/**
 * Maigret username lookup through the local wrapper service (maigret/app/main.py, Maigret 0.6.6):
 *   POST {MAIGRET_BASE_URL}/lookup {"username"} -> {"found": [{"site", "url", "tags"}]}
 *   400 invalid username, 429 busy (one lookup at a time), 504 timed out, 502 failed.
 * Username matches can be false positives: everything is stored at confidence 0.55 and titled as
 * "possible" (edges below 0.6 render dashed in the graph).
 */

export const MAIGRET_SOURCE = "maigret";
export const MAIGRET_CONFIDENCE = 0.55;
export const MAX_SITES = 50;
const USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;

/** Same list as the wrapper (Maigret 0.6.6 tag names); applied again here as defence in depth. */
export const SENSITIVE_TAGS: ReadonlySet<string> = new Set([
  "porn", "erotic", "webcam", "dating",
  "medicine", "psychology", "religion", "esoteric",
  "gambling", "cybercriminal", "hacking", "firearms",
  "tor", "i2p", "geosocial", "torrent",
]);

export const mapMaigretFound = (username: string, body: unknown): ProviderResult => {
  const seed = normalizeValue("username", username);
  const seedRef = `username:${seed}`;
  const entities: ProviderEntity[] = [{ type: "username", value: seed, confidence: 1 }];
  const edges: ProviderEdge[] = [];
  const findings: ProviderFinding[] = [];
  const found = (body as { found?: unknown } | null)?.found;
  if (!Array.isArray(found)) return { entities, edges, findings };

  const seenSites = new Set<string>();
  for (const item of found) {
    if (findings.length >= MAX_SITES) break;
    if (!item || typeof item !== "object") continue;
    const { site, url, tags } = item as { site?: unknown; url?: unknown; tags?: unknown };
    if (typeof site !== "string" || typeof url !== "string") continue;
    const tagList = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase()) : [];
    if (tagList.some((t) => SENSITIVE_TAGS.has(t))) continue;
    const safeUrl = safeHttpUrl(url);
    const name = cleanText(site).slice(0, 100);
    if (!safeUrl || !name || seenSites.has(name.toLowerCase())) continue;
    seenSites.add(name.toLowerCase());

    const profileRef = `profile:${normalizeValue("profile", safeUrl)}`;
    entities.push({ type: "profile", value: safeUrl, confidence: MAIGRET_CONFIDENCE });
    edges.push({ fromRef: seedRef, toRef: profileRef, relationship: "HAS_PROFILE", confidence: MAIGRET_CONFIDENCE, evidenceKey: name });
    findings.push({
      entityRef: profileRef,
      category: "exposure",
      severity: "low",
      title: cleanText(`Possible account on ${name} (unverified username match)`),
      sourceUrl: safeUrl,
      confidence: MAIGRET_CONFIDENCE,
      key: name,
      source: MAIGRET_SOURCE,
    });
  }
  return { entities, edges, findings };
};

export class MaigretProvider implements ScanProvider {
  name = "maigret";
  findingSource = MAIGRET_SOURCE;
  /** the wrapper runs one lookup at a time */
  maxConcurrent = 1;

  get timeoutMs(): number {
    return env.maigretTimeoutMs;
  }

  supports(inputType: ScanInputType): boolean {
    return inputType === "username";
  }

  async run(ctx: ProviderContext): Promise<ProviderResult> {
    if (ctx.inputType !== "username") throw new ProviderError("input type not supported");
    if (!env.maigretBaseUrl) throw new ProviderError("Maigret is not configured");
    const username = normalizeValue("username", ctx.inputValue);
    if (!USERNAME_RE.test(username)) throw new ProviderError("username format not supported by Maigret");

    let res: Response;
    try {
      res = await fetch(`${env.maigretBaseUrl}/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ username }),
        signal: ctx.signal,
        redirect: "error",
      });
    } catch {
      if (ctx.signal.aborted) throw new ProviderError("aborted");
      throw new ProviderError("Maigret unreachable");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 429) throw new ProviderError("Maigret busy");
      if (res.status === 504) throw new ProviderError("Maigret lookup timed out");
      throw new ProviderError("Maigret lookup failed");
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ProviderError("Maigret returned an invalid response");
    }
    return mapMaigretFound(username, body);
  }
}
