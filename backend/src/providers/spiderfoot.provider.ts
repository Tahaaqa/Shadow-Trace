import { randomBytes } from "node:crypto";
import { env } from "../config/env";
import { DigestClient } from "./digest-auth";
import { mapSpiderFootEvents } from "./spiderfoot.mapping";
import { ProviderContext, ProviderError, ProviderResult, ScanInputType, ScanProvider } from "./provider";

/**
 * SpiderFoot (official repo, commit 0f815a2) over its web UI JSON endpoints, Digest auth.
 * Endpoints and parameters verified in sfwebui.py:
 *   POST /startscan  scanname, scantarget, modulelist, typelist, usecase  (Accept: application/json -> ["SUCCESS", id])
 *     usecase is matched case-sensitively against module "useCases" ("Passive", "Footprint", "Investigate"):
 *     lowercase "passive" selects no modules and SpiderFoot answers ["ERROR", "...no modules specified..."].
 *   GET  /scanstatus?id=        -> [name, target, created, started, ended, status, riskmatrix] | []
 *   GET  /scaneventresults?id=&eventType=ALL&filterfp=1
 *   GET  /stopscan?id=          -> "" (400 when already finished/aborted)
 *   GET  /scandelete?id=        -> "" (400 while RUNNING/STARTING/STARTED)
 *   GET  /ping                  -> ["SUCCESS", version]
 * Providers never touch the database, and nothing here logs targets, credentials or bodies.
 */

/**
 * Fast passive modules per input type (all in the "Passive" group, none needs an API key, each produces
 * types the mapping stores). Verified against modules/*.py of the pinned commit. Username sites are
 * covered by Maigret, so sfp_accounts is not used.
 */
export const SPIDERFOOT_MODULES: Readonly<Record<"email" | "username" | "domain", readonly string[]>> = {
  email: ["sfp_gravatar", "sfp_myspace", "sfp_pgp"],
  username: ["sfp_keybase"],
  domain: ["sfp_dnsresolve", "sfp_crt", "sfp_pgp", "sfp_emailformat", "sfp_spamhaus", "sfp_phishtank", "sfp_abusech"],
};

const DONE_OK = "FINISHED";
const DONE_FAILED = new Set(["ERROR-FAILED", "ABORTED"]);
const DELETABLE = new Set(["FINISHED", "ABORTED", "ERROR-FAILED"]);
const SCAN_ID_RE = /^[A-Za-z0-9]{1,64}$/;

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ProviderError("aborted"));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new ProviderError("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export const isSpiderFootConfigured = (): boolean =>
  !!env.spiderfootBaseUrl && !!env.spiderfootUser && !!env.spiderfootPassword;

export class SpiderFootClient {
  private readonly http: DigestClient;

  constructor(
    baseUrl = env.spiderfootBaseUrl,
    user = env.spiderfootUser,
    password = env.spiderfootPassword,
    private readonly requestTimeoutMs = env.spiderfootRequestTimeoutMs
  ) {
    this.http = new DigestClient(baseUrl, user, password);
  }

  private async json(path: string, opts: { form?: URLSearchParams; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? this.requestTimeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.http.fetch(path, {
        method: opts.form ? "POST" : "GET",
        form: opts.form,
        headers: { Accept: "application/json" },
        signal,
      });
    } catch {
      if (opts.signal?.aborted) throw new ProviderError("aborted");
      throw new ProviderError("SpiderFoot unreachable");
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError("SpiderFoot authentication failed");
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new ProviderError("SpiderFoot request failed");
    if (text === "") return "";
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ProviderError("SpiderFoot returned an invalid response");
    }
  }

  async ping(timeoutMs?: number): Promise<boolean> {
    try {
      const r = await this.json("/ping", { timeoutMs });
      return Array.isArray(r) && r[0] === "SUCCESS";
    } catch {
      return false;
    }
  }

  async startScan(target: string, signal: AbortSignal, modules: readonly string[] = []): Promise<string> {
    const form = new URLSearchParams({
      scanname: `shadowtrace-${randomBytes(6).toString("hex")}`, // never the target
      scantarget: target,
      // a module list wins over the use case in SpiderFoot; the use case stays as the fallback
      modulelist: modules.join(","),
      typelist: "",
      usecase: spiderfootUsecaseName(env.spiderfootUsecase),
    });
    const r = await this.json("/startscan", { form, signal });
    if (Array.isArray(r) && r[0] === "SUCCESS" && typeof r[1] === "string" && SCAN_ID_RE.test(r[1])) return r[1];
    throw new ProviderError("SpiderFoot could not start the scan");
  }

  async status(id: string, signal?: AbortSignal): Promise<string | null> {
    const r = await this.json(`/scanstatus?id=${encodeURIComponent(id)}`, { signal });
    return Array.isArray(r) && typeof r[5] === "string" ? r[5] : null;
  }

  async results(id: string, signal: AbortSignal): Promise<unknown> {
    return this.json(`/scaneventresults?id=${encodeURIComponent(id)}&eventType=ALL&filterfp=1`, { signal, timeoutMs: this.requestTimeoutMs * 4 });
  }

  async stop(id: string): Promise<void> {
    await this.json(`/stopscan?id=${encodeURIComponent(id)}`).catch(() => undefined);
  }

  async delete(id: string): Promise<void> {
    await this.json(`/scandelete?id=${encodeURIComponent(id)}`).catch(() => undefined);
  }
}

/** SpiderFoot's module group name for our (lowercase) setting: "passive" -> "Passive". */
export const spiderfootUsecaseName = (usecase: string): string => usecase.charAt(0).toUpperCase() + usecase.slice(1);

export const spiderfootTarget = (inputType: ScanInputType, value: string): string =>
  // SpiderFoot detects a USERNAME target only when it is wrapped in double quotes
  inputType === "username" ? `"${value.replace(/"/g, "")}"` : value;

export class SpiderFootProvider implements ScanProvider {
  name = "spiderfoot";
  findingSource = /^spiderfoot:/;

  constructor(
    private readonly client = new SpiderFootClient(),
    private readonly pollMs = env.spiderfootPollMs,
    private readonly maxRuntimeMs?: number
  ) {}

  get timeoutMs(): number {
    return env.spiderfootTimeoutMs;
  }

  get maxConcurrent(): number {
    return env.spiderfootMaxConcurrent;
  }

  supports(inputType: ScanInputType): boolean {
    return inputType === "email" || inputType === "username" || inputType === "domain";
  }

  async run(ctx: ProviderContext): Promise<ProviderResult> {
    if (!isSpiderFootConfigured()) throw new ProviderError("SpiderFoot is not configured");
    const modules = SPIDERFOOT_MODULES[ctx.inputType as keyof typeof SPIDERFOOT_MODULES] ?? [];
    const id = await this.client.startScan(spiderfootTarget(ctx.inputType, ctx.inputValue), ctx.signal, modules);
    ctx.onExternalScanId?.(id);
    const deadline = Date.now() + (this.maxRuntimeMs ?? env.spiderfootMaxRuntimeMs);
    try {
      for (;;) {
        if (ctx.signal.aborted) throw new ProviderError("aborted");
        const status = await this.client.status(id, ctx.signal);
        if (status === DONE_OK) break;
        if (status && DONE_FAILED.has(status)) throw new ProviderError("SpiderFoot scan failed");
        if (Date.now() >= deadline) {
          // soft limit: stop SpiderFoot and keep what it found so far
          await this.client.stop(id);
          await this.waitUntilStopped(id, ctx.signal);
          break;
        }
        await sleep(this.pollMs, ctx.signal);
      }
      const rows = await this.client.results(id, ctx.signal);
      return mapSpiderFootEvents({ rows, seed: { type: ctx.inputType, value: ctx.inputValue } }).result;
    } catch (err) {
      if (ctx.signal.aborted) await this.stopAndWait(id);
      throw err instanceof ProviderError ? err : new ProviderError("SpiderFoot scan failed");
    } finally {
      await this.deleteWhenStopped(id);
    }
  }

  /** stopscan; deleteWhenStopped then waits (bounded) until SpiderFoot reports ABORTED. */
  private async stopAndWait(id: string): Promise<void> {
    await this.client.stop(id);
  }

  private async waitUntilStopped(id: string, signal?: AbortSignal): Promise<void> {
    for (let i = 0; i < 12; i++) {
      const status = await this.client.status(id, signal).catch(() => null);
      if (status === null || DELETABLE.has(status)) return;
      await sleep(Math.min(this.pollMs, 5000), signal);
    }
  }

  private async deleteWhenStopped(id: string): Promise<void> {
    // scandelete refuses RUNNING/STARTING/STARTED (and an ABORT-REQUESTED scan is still winding down)
    for (let i = 0; i < 12; i++) {
      const status = await this.client.status(id).catch(() => null);
      if (status === null || DELETABLE.has(status)) break;
      await sleep(Math.min(this.pollMs, 5000));
    }
    await this.client.delete(id);
  }
}
