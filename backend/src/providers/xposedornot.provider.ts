import { env } from "../config/env";
import { normalizeValue } from "../services/graph.service";
import { cleanText, safeHttpUrl } from "./spiderfoot.mapping";
import { ProviderContext, ProviderEdge, ProviderEntity, ProviderError, ProviderFinding, ProviderResult, ScanInputType, ScanProvider } from "./provider";

/**
 * XposedOrNot free email breach check (no API key).
 * Endpoint verified in https://xposedornot.com/api_doc (03-Jun-2026) and one live call:
 *   GET /v1/breach-analytics?email=<email>
 *   found:     { ExposedBreaches: { breaches_details: [{ breach, xposed_data: "A;B;", xposed_date, references, verified, ... }] }, ... }
 *   not found: HTTP 200 with ExposedBreaches null (404 is also treated as "not found")
 * Free limits for this endpoint: 2/s, 25/hour, 100/day per IP; 429 when an hourly/daily cap is hit.
 * Only the investigation's own seed email is ever sent. Passwords, password risk labels and record
 * counts are never stored; only breach names, a severity and a short title are kept.
 */

export const XON_SOURCE = "xposedornot";
export const MAX_BREACHES = 500;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const HIGH_DATA = /password|credit card|bank account|financial|account balance|payment/i;

export const severityFromDataClasses = (xposedData: unknown): "high" | "medium" => {
  if (typeof xposedData !== "string") return "medium";
  const classes = xposedData.split(";").map((s) => s.trim()).filter(Boolean);
  return classes.some((c) => HIGH_DATA.test(c)) ? "high" : "medium";
};

/** In-process limiter kept below the free limits. Never retries; a hit means "rate limited". */
export class XonRateLimiter {
  private sent: number[] = [];
  private blockedUntil = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly now: () => number = Date.now) {}

  reset(): void {
    this.sent = [];
    this.blockedUntil = 0;
    this.chain = Promise.resolve();
  }

  /** After a 429: stop sending until Retry-After (seconds, max 1 day) or one hour. */
  block(retryAfterSeconds: number | null): void {
    const ms = retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, DAY) : HOUR;
    this.blockedUntil = Math.max(this.blockedUntil, this.now() + ms);
  }

  /** Resolves when a request may be sent (spacing >= min interval), or throws "rate limited". */
  acquire(signal: AbortSignal): Promise<void> {
    const next = this.chain.then(() => this.take(signal));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async take(signal: AbortSignal): Promise<void> {
    const t = this.now();
    this.sent = this.sent.filter((s) => t - s < DAY);
    if (t < this.blockedUntil) throw new ProviderError("rate limited");
    if (this.sent.length >= env.xposedornotDailyCap) throw new ProviderError("rate limited");
    if (this.sent.filter((s) => t - s < HOUR).length >= env.xposedornotHourlyCap) throw new ProviderError("rate limited");
    const last = this.sent[this.sent.length - 1];
    const wait = last === undefined ? 0 : Math.max(0, last + env.xposedornotMinIntervalMs - t);
    if (wait > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, wait);
        const onAbort = () => { clearTimeout(timer); reject(new ProviderError("aborted")); };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    this.sent.push(this.now());
  }
}

export const xonLimiter = new XonRateLimiter();

const parseRetryAfter = (v: string | null): number | null => {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const mapXonBreaches = (seedEmail: string, body: unknown): ProviderResult => {
  const email = normalizeValue("email", seedEmail);
  const seedRef = `email:${email}`;
  const entities: ProviderEntity[] = [{ type: "email", value: email, confidence: 1 }];
  const edges: ProviderEdge[] = [];
  const findings: ProviderFinding[] = [];
  const details = (body as any)?.ExposedBreaches?.breaches_details;
  if (!Array.isArray(details)) return { entities, edges, findings };

  const seen = new Set<string>();
  for (const item of details) {
    if (findings.length >= MAX_BREACHES) break;
    if (!item || typeof item !== "object" || typeof item.breach !== "string") continue;
    const name = cleanText(item.breach).slice(0, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const year = typeof item.xposed_date === "string" && /^\d{4}$/.test(item.xposed_date.trim()) ? ` (${item.xposed_date.trim()})` : "";
    const ref = `breach:${normalizeValue("breach", name)}`;
    const confidence = item.verified === false ? 0.7 : 0.9;
    const url = typeof item.references === "string" ? safeHttpUrl(item.references) : null;
    entities.push({ type: "breach", value: name, confidence });
    edges.push({ fromRef: seedRef, toRef: ref, relationship: "FOUND_IN_BREACH", confidence, evidenceKey: name });
    findings.push({
      entityRef: ref,
      category: "breach",
      severity: severityFromDataClasses(item.xposed_data),
      title: cleanText(`Email found in breach: ${name}${year}`),
      ...(url ? { sourceUrl: url } : {}),
      confidence,
      key: name,
      source: XON_SOURCE,
    });
  }
  return { entities, edges, findings };
};

export class XposedOrNotProvider implements ScanProvider {
  name = "xposedornot";
  findingSource = XON_SOURCE;

  constructor(private readonly limiter: XonRateLimiter = xonLimiter) {}

  get timeoutMs(): number {
    return env.xposedornotTimeoutMs;
  }

  supports(inputType: ScanInputType): boolean {
    return inputType === "email";
  }

  async run(ctx: ProviderContext): Promise<ProviderResult> {
    if (ctx.inputType !== "email") throw new ProviderError("input type not supported");
    // the seed email only: other providers' discoveries never reach this provider
    const email = normalizeValue("email", ctx.inputValue);
    await this.limiter.acquire(ctx.signal);
    let res: Response;
    try {
      res = await fetch(`${env.xposedornotBaseUrl}/v1/breach-analytics?email=${encodeURIComponent(email)}`, {
        headers: { Accept: "application/json", "User-Agent": "ShadowTrace" },
        signal: ctx.signal,
        redirect: "error",
      });
    } catch {
      if (ctx.signal.aborted) throw new ProviderError("aborted");
      throw new ProviderError("XposedOrNot unreachable");
    }
    if (res.status === 429) {
      this.limiter.block(parseRetryAfter(res.headers.get("retry-after")));
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError("rate limited");
    }
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return mapXonBreaches(email, null);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError("XposedOrNot request failed");
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ProviderError("XposedOrNot returned an invalid response");
    }
    return mapXonBreaches(email, body);
  }
}
