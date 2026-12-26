import http from "node:http";
import { AddressInfo } from "node:net";
import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { env, validateEnv } from "../src/config/env";
import { Entity, Event, Finding, Scan } from "../src/models";
import { SyntheticProvider } from "../src/providers/synthetic.provider";
import { XonRateLimiter, mapXonBreaches, severityFromDataClasses, xonLimiter } from "../src/providers/xposedornot.provider";

const SEED = "orch.seed@example.com";

interface XonState { status: number; body: unknown; emails: string[]; headers?: Record<string, string> }

const breachBody = (...items: Array<Record<string, unknown>>) => ({
  BreachMetrics: { passwords_strength: [{ PlainText: 1 }] },
  BreachesSummary: { site: items.map((i) => i.breach).join(";") },
  ExposedBreaches: { breaches_details: items },
  ExposedPastes: null,
  PasteMetrics: null,
  PastesSummary: { cnt: 0, domain: "", tmpstmp: "" },
});

const startXon = async (state: XonState) => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/v1/breach-analytics") { res.writeHead(404); res.end(); return; }
    state.emails.push(url.searchParams.get("email") ?? "");
    res.writeHead(state.status, { "Content-Type": "application/json", ...(state.headers ?? {}) });
    res.end(JSON.stringify(state.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

const waitForScan = async (token: string, scanId: string, timeoutMs = 8000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await request(app).get(`/api/scans/${scanId}`).set("Authorization", `Bearer ${token}`);
    if (res.status === 200 && ["completed", "failed"].includes(res.body.status)) return res.body;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("scan did not finish in time");
};

const setup = async (email: string) => {
  const token = (await registerAndLogin(email)).loginRes.body.accessToken as string;
  const inv = await request(app).post("/api/investigations").set("Authorization", `Bearer ${token}`)
    .send({ label: "Orch", inputType: "email", inputValue: SEED, consent: true });
  expect(inv.status).toBe(201);
  return { token, invId: inv.body._id as string };
};

const runScan = async (token: string, invId: string) => {
  const s = await request(app).post(`/api/investigations/${invId}/scan`).set("Authorization", `Bearer ${token}`);
  expect(s.status).toBe(202);
  return waitForScan(token, s.body.scanId);
};

const providerEvents = async (invId: string, scanId: string) =>
  (await Event.find({ investigationId: invId, type: /^PROVIDER_/, "payload.scanId": scanId }).lean())
    .map((e: any) => `${e.type}:${e.payload.provider}:${e.payload.reason ?? ""}`).sort();

describe("multi-provider orchestration + XposedOrNot", () => {
  const orig = { ...env, scanProviders: [...env.scanProviders] };
  let xon: Awaited<ReturnType<typeof startXon>>;
  let state: XonState;

  beforeEach(async () => {
    state = { status: 200, body: breachBody({ breach: "BreachA", xposed_data: "Email addresses;Passwords;", xposed_date: "2019", password_risk: "plaintext", xposed_records: 123, verified: true }), emails: [] };
    xon = await startXon(state);
    env.xposedornotBaseUrl = xon.url;
    env.xposedornotMinIntervalMs = 1;
    env.syntheticScanDelayMs = 0;
    env.scanTimeoutMs = 30000;
    env.scanProviders = ["synthetic", "xposedornot", "maigret"];
    xonLimiter.reset();
  });
  afterEach(async () => {
    Object.assign(env, orig, { scanProviders: [...orig.scanProviders] });
    jest.restoreAllMocks();
    xonLimiter.reset();
    await new Promise((r) => xon.server.close(r));
  });

  test("all providers run; events per provider; entities dedupe across providers; XposedOrNot only gets the seed email", async () => {
    const { token, invId } = await setup("o1@example.com");
    const scan = await runScan(token, invId);
    expect(scan.status).toBe("completed");
    expect(await providerEvents(invId, scan.id)).toEqual([
      "PROVIDER_COMPLETED:synthetic:",
      "PROVIDER_COMPLETED:xposedornot:",
      "PROVIDER_SKIPPED:maigret:input type not supported",
    ]);
    // synthetic discovers other identifiers; XposedOrNot still only ever receives the seed email
    expect(state.emails).toEqual([SEED]);
    expect(await Entity.countDocuments({ investigationId: invId, type: "email", normalizedValue: SEED })).toBe(1);
    const f = await Finding.findOne({ investigationId: invId, source: "xposedornot" }).lean();
    expect(f).toMatchObject({ category: "breach", severity: "high", rawReference: "BreachA", title: "Email found in breach: BreachA (2019)" });
    const completed = await Event.findOne({ investigationId: invId, type: "PROVIDER_COMPLETED", "payload.provider": "xposedornot" }).lean();
    expect(completed!.payload).toMatchObject({ entities: 2, findings: 1, ms: expect.any(Number) });
  });

  test("partial failure completes the scan with PROVIDER_FAILED; a failed provider keeps its earlier findings", async () => {
    const { token, invId } = await setup("o2@example.com");
    expect((await runScan(token, invId)).status).toBe("completed");
    expect(await Finding.countDocuments({ investigationId: invId, source: "xposedornot" })).toBe(1);

    state.status = 500;
    state.body = { error: "boom" };
    const scan2 = await runScan(token, invId);
    expect(scan2.status).toBe("completed");
    expect(await providerEvents(invId, scan2.id)).toContain("PROVIDER_FAILED:xposedornot:XposedOrNot request failed");
    expect(await Finding.countDocuments({ investigationId: invId, source: "xposedornot" })).toBe(1);
    expect(await Event.countDocuments({ investigationId: invId, type: "FINDING_REMOVED", "payload.key": "BreachA" })).toBe(0);
  });

  test("a successful provider still removes its own stale findings", async () => {
    const { token, invId } = await setup("o3@example.com");
    await runScan(token, invId);
    state.body = breachBody({ breach: "BreachB", xposed_data: "Email addresses;Names" });
    await runScan(token, invId);
    const xonFindings = await Finding.find({ investigationId: invId, source: "xposedornot" }).lean();
    expect(xonFindings.map((f) => [f.rawReference, f.severity])).toEqual([["BreachB", "medium"]]);
  });

  test("all failed fails the scan", async () => {
    jest.spyOn(SyntheticProvider.prototype, "run").mockRejectedValue(new Error("down"));
    state.status = 500;
    const { token, invId } = await setup("o4@example.com");
    const scan = await runScan(token, invId);
    expect(scan.status).toBe("failed");
    expect(scan.error).toBe("All sources failed");
    expect(await providerEvents(invId, scan.id)).toEqual([
      "PROVIDER_FAILED:synthetic:provider error",
      "PROVIDER_FAILED:xposedornot:XposedOrNot request failed",
      "PROVIDER_SKIPPED:maigret:input type not supported",
    ]);
  });

  test("a provider at its concurrency cap is skipped as busy; nothing runnable fails the scan", async () => {
    env.scanProviders = ["spiderfoot", "maigret"];
    env.spiderfootMaxConcurrent = 0;
    const { token, invId } = await setup("o5@example.com");
    const scan = await runScan(token, invId);
    expect(scan.status).toBe("failed");
    expect(scan.error).toBe("No source available for this input");
    expect(await providerEvents(invId, scan.id)).toEqual(["PROVIDER_SKIPPED:maigret:input type not supported", "PROVIDER_SKIPPED:spiderfoot:provider busy"]);
  });

  test("429 -> PROVIDER_FAILED rate limited, no retry, later scans do not call XposedOrNot while blocked", async () => {
    state.status = 429;
    state.headers = { "Retry-After": "3600" };
    state.body = { message: "limit" };
    const { token, invId } = await setup("o6@example.com");
    const s1 = await runScan(token, invId);
    expect(s1.status).toBe("completed");
    expect(await providerEvents(invId, s1.id)).toContain("PROVIDER_FAILED:xposedornot:rate limited");
    expect(state.emails).toHaveLength(1);
    const s2 = await runScan(token, invId);
    expect(await providerEvents(invId, s2.id)).toContain("PROVIDER_FAILED:xposedornot:rate limited");
    expect(state.emails).toHaveLength(1);
  });

  test("no credentials or password data are stored", async () => {
    state.body = breachBody({ breach: "BreachC", xposed_data: "Passwords", password_risk: "plaintext", password: "hunter2", hash: "5f4dcc3b5aa765d61d8327deb882cf99", xposed_records: 999 });
    const { token, invId } = await setup("o7@example.com");
    await runScan(token, invId);
    const stored = JSON.stringify([
      await Entity.find({ investigationId: invId }).lean(),
      await Finding.find({ investigationId: invId }).lean(),
      await Event.find({ investigationId: invId }).lean(),
    ]);
    for (const s of ["hunter2", "5f4dcc3b", "plaintext", "999"]) expect(stored).not.toContain(s);
  });

  test("report coverage lists the latest scan's providers", async () => {
    const { token, invId } = await setup("o8@example.com");
    await runScan(token, invId);
    state.status = 500;
    await runScan(token, invId);
    const res = await request(app).get(`/api/investigations/${invId}/report`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const cov = res.body.coverage.map((c: any) => `${c.provider}:${c.status}`).sort();
    expect(cov).toEqual(["maigret:skipped", "synthetic:completed", "xposedornot:failed"]);
    for (const c of res.body.coverage) expect(Object.keys(c).sort()).toEqual(["at", "provider", "status"]);
    const latest = await Scan.findOne({ investigationId: invId }).sort({ startedAt: -1 }).lean();
    expect(latest!.provider).toBe("synthetic,xposedornot,maigret");
  });

  test("unknown provider names are rejected at startup", () => {
    env.scanProviders = ["spiderfoot", "hibp"];
    expect(() => validateEnv()).toThrow(/unknown providers: hibp/);
  });
});

describe("XposedOrNot mapping and limiter", () => {
  const orig = { ...env };
  afterEach(() => Object.assign(env, orig));

  test("severity from data classes", () => {
    expect(severityFromDataClasses("Email addresses;Passwords;")).toBe("high");
    expect(severityFromDataClasses("Credit card details")).toBe("high");
    expect(severityFromDataClasses("Financial transactions;Names")).toBe("high");
    expect(severityFromDataClasses("Email addresses;Names")).toBe("medium");
    expect(severityFromDataClasses(undefined)).toBe("medium");
  });

  test("not-found and garbage responses map to no breaches; markup and bad URLs are cleaned", () => {
    const nf = { BreachMetrics: null, BreachesSummary: { site: "" }, ExposedBreaches: null, ExposedPastes: null, PasteMetrics: null, PastesSummary: { cnt: 0, domain: "", tmpstmp: "" } };
    expect(mapXonBreaches(SEED, nf).findings).toEqual([]);
    expect(mapXonBreaches(SEED, "x").findings).toEqual([]);
    const r = mapXonBreaches(SEED, breachBody({ breach: "<b>Evil</b>", references: "javascript:alert(1)" }, { breach: 42 }, { breach: "Evil" }));
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].title).toBe("Email found in breach: Evil");
    expect(r.findings[0].sourceUrl).toBeUndefined();
    expect(r.edges).toEqual([expect.objectContaining({ fromRef: `email:${SEED}`, relationship: "FOUND_IN_BREACH" })]);
  });

  test("limiter: hourly and daily caps, min spacing, block after 429", async () => {
    let now = 1_000_000;
    const lim = new XonRateLimiter(() => now);
    const signal = new AbortController().signal;
    env.xposedornotHourlyCap = 2;
    env.xposedornotDailyCap = 3;
    env.xposedornotMinIntervalMs = 1;
    await lim.acquire(signal);
    now += 10;
    await lim.acquire(signal);
    now += 10;
    await expect(lim.acquire(signal)).rejects.toThrow("rate limited"); // hourly
    now += 60 * 60 * 1000;
    await lim.acquire(signal);
    now += 60 * 60 * 1000;
    await expect(lim.acquire(signal)).rejects.toThrow("rate limited"); // daily
    now += 24 * 60 * 60 * 1000;
    await lim.acquire(signal);
    lim.block(120);
    now += 60 * 1000;
    await expect(lim.acquire(signal)).rejects.toThrow("rate limited");
    now += 61 * 1000;
    await lim.acquire(signal);
  });

  test("limiter spaces requests by the minimum interval", async () => {
    env.xposedornotMinIntervalMs = 200;
    const lim = new XonRateLimiter();
    const signal = new AbortController().signal;
    const t0 = Date.now();
    await lim.acquire(signal);
    await lim.acquire(signal);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
  });
});
