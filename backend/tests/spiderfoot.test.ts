import http from "node:http";
import { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { env } from "../src/config/env";
import { Entity, Finding, Scan, Session, User } from "../src/models";
import { mapSpiderFootEvents, MAX_ENTITIES } from "../src/providers/spiderfoot.mapping";
import { SPIDERFOOT_MODULES, SpiderFootClient, SpiderFootProvider, spiderfootTarget } from "../src/providers/spiderfoot.provider";
import { parseDigestChallenge } from "../src/providers/digest-auth";
import { ProviderError } from "../src/providers/provider";
import { makeAccessToken } from "./helpers";

const SF_USER = "sfuser";
const SF_PASS = "sf-test-password-not-real-123";
const REALM = "0.0.0.0";
const NONCE = "testnonce123";
const TARGET = "victim.person@example.com";

const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** SpiderFoot row: [lastSeen, data, sourceData, module, confidence, visibility, risk, hash, fp, parentFp, type] */
const row = (type: string, data: string, sourceData = TARGET, module = "sfp_test", opts: { conf?: number; risk?: number; fp?: number } = {}) =>
  ["2026-12-01 10:00:00", data, sourceData, module, opts.conf ?? 100, 100, opts.risk ?? 0, `h${Math.random()}`, opts.fp ?? 0, 0, type];

interface FakeState {
  calls: string[];
  statuses: string[]; // returned in order by /scanstatus; the last one repeats
  rows: unknown[];
  startResponse?: unknown;
  stopped: boolean;
  deleted: boolean;
  authFailures: number;
  bodies: string[];
}

const startFake = async (state: FakeState) => {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    const params: Record<string, string> = {};
    for (const m of auth.matchAll(/(\w+)="?([^",]*)"?/g)) params[m[1]] = m[2];
    const ha1 = md5(`${SF_USER}:${REALM}:${SF_PASS}`);
    const ha2 = md5(`${req.method}:${params.uri}`);
    const expected = md5(`${ha1}:${NONCE}:${params.nc}:${params.cnonce}:auth:${ha2}`);
    if (!auth.startsWith("Digest ") || params.username !== SF_USER || params.response !== expected || params.uri !== req.url) {
      if (auth) state.authFailures++;
      res.writeHead(401, { "WWW-Authenticate": `Digest realm="${REALM}", nonce="${NONCE}", algorithm="MD5", qop="auth"` });
      res.end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      state.calls.push(url.pathname);
      if (body) state.bodies.push(body);
      const json = (status: number, v: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(v));
      };
      switch (url.pathname) {
        case "/ping":
          return json(200, ["SUCCESS", "4.0.0"]);
        case "/startscan":
          return json(200, state.startResponse ?? ["SUCCESS", "ABC123"]);
        case "/scanstatus": {
          const s = state.stopped ? "ABORTED" : state.statuses.length > 1 ? state.statuses.shift()! : state.statuses[0];
          return json(200, ["n", "t", "c", "s", "e", s, {}]);
        }
        case "/scaneventresults":
          return json(200, state.rows);
        case "/stopscan":
          state.stopped = true;
          return json(200, "");
        case "/scandelete":
          state.deleted = true;
          return json(200, "");
        default:
          return json(404, null);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
};

const newState = (over: Partial<FakeState> = {}): FakeState => ({
  calls: [], statuses: ["RUNNING", "FINISHED"], rows: [], stopped: false, deleted: false, authFailures: 0, bodies: [], ...over,
});

const ctx = (signal = new AbortController().signal) => ({
  investigationId: "i1", inputType: "email" as const, inputValue: TARGET, scanNumber: 1, signal,
});

describe("spiderfoot mapping", () => {
  test("allow-list: entities, profiles, breaches, infrastructure; never-store and unknown types are dropped", () => {
    const { result, stats } = mapSpiderFootEvents({
      seed: { type: "email", value: TARGET },
      rows: [
        row("INTERNET_NAME", "example.com"),
        row("IP_ADDRESS", "192.0.2.10", "example.com"),
        row("USERNAME", "victim_person"),
        row("ACCOUNT_EXTERNAL_OWNED", "GitHub (Category: coding)\n&lt;SFURL&gt;https://github.com/victim_person&lt;/SFURL&gt;", "victim_person", "sfp_accounts", { conf: 80 }),
        row("SOCIAL_MEDIA", "Twitter: <SFURL>javascript:alert(1)</SFURL>"),
        row("EMAILADDR_COMPROMISED", `${TARGET} [ExampleBreach]`, TARGET, "sfp_haveibeenpwned", { risk: 60 }),
        row("MALICIOUS_IPADDR", "abuse.example [192.0.2.10]", "192.0.2.10", "sfp_abuse", { risk: 80 }),
        row("PASSWORD_COMPROMISED", "hunter2"),
        row("HASH_COMPROMISED", "5f4dcc3b5aa765d61d8327deb882cf99"),
        row("HUMAN_NAME", "Victim Person"),
        row("PHONE_NUMBER", "+15550100"),
        row("PHYSICAL_ADDRESS", "1 Main St"),
        row("RAW_RIR_DATA", "<html>big page</html>"),
        row("TARGET_WEB_CONTENT", "page content"),
        row("INTERNET_NAME", "fp.example.com", TARGET, "sfp_test", { fp: 1 }),
      ],
    });
    const json = JSON.stringify(result);
    for (const secret of ["hunter2", "5f4dcc3b", "Victim Person", "+15550100", "1 Main St", "big page", "page content", "javascript:", "fp.example.com"]) {
      expect(json).not.toContain(secret);
    }
    expect(stats.dropped).toBe(5);
    expect(stats.unknown).toBe(2);
    expect(stats.unknownTypes).toEqual({ RAW_RIR_DATA: 1, TARGET_WEB_CONTENT: 1 });

    const types = result.entities.map((e) => `${e.type}:${e.value}`).sort();
    expect(types).toEqual(["domain:example.com", "email:victim.person@example.com", "ip:192.0.2.10", "profile:https://github.com/victim_person", "username:victim_person"].sort());

    const exposure = result.findings.find((f) => f.category === "exposure")!;
    expect(exposure.sourceUrl).toBe("https://github.com/victim_person");
    expect(exposure.title).toBe("Public account: GitHub (Category: coding)");
    expect(exposure.confidence).toBeCloseTo(0.8);
    expect(exposure.source).toBe("spiderfoot:sfp_accounts");

    const breach = result.findings.find((f) => f.category === "breach")!;
    expect(breach).toMatchObject({ severity: "high", title: "Email address found in breach data: ExampleBreach", entityRef: `email:${TARGET}` });

    const infra = result.findings.find((f) => f.category === "infrastructure")!;
    expect(infra).toMatchObject({ severity: "critical", entityRef: "ip:192.0.2.10", source: "spiderfoot:sfp_abuse" });
    expect(result.findings).toHaveLength(3);

    // edges child -> parent through sourceData, else -> seed
    const edges = result.edges.map((e) => `${e.fromRef}>${e.toRef}`);
    expect(edges).toContain("ip:192.0.2.10>domain:example.com");
    expect(edges).toContain(`domain:example.com>email:${TARGET}`);
    expect(edges).toContain("profile:https://github.com/victim_person>username:victim_person");
  });

  test("text is unescaped, stripped of markup and truncated; keys are stable; caps apply", () => {
    const long = "x".repeat(300);
    const a = mapSpiderFootEvents({ seed: { type: "domain", value: "example.com" }, rows: [row("VULNERABILITY_GENERAL", `&lt;b&gt;${long}&lt;/b&gt;`, "example.com")] });
    const b = mapSpiderFootEvents({ seed: { type: "domain", value: "example.com" }, rows: [row("VULNERABILITY_GENERAL", `&lt;b&gt;${long}&lt;/b&gt;`, "example.com")] });
    const f = a.result.findings[0];
    expect(f.title.length).toBeLessThanOrEqual(200);
    expect(f.title).not.toMatch(/[<>]/);
    expect(f.key).toBe(b.result.findings[0].key); // row hashes differ, key does not

    const many = Array.from({ length: MAX_ENTITIES + 50 }, (_, i) => row("INTERNET_NAME", `h${i}.example.com`));
    const capped = mapSpiderFootEvents({ seed: { type: "domain", value: "example.com" }, rows: many });
    expect(capped.result.entities.length).toBe(MAX_ENTITIES);
    expect(capped.stats.capped).toBe(51);
  });

  test("garbage input never throws", () => {
    expect(() => mapSpiderFootEvents({ seed: { type: "email", value: TARGET }, rows: "nope" })).not.toThrow();
    expect(() => mapSpiderFootEvents({ seed: { type: "email", value: TARGET }, rows: [null, 1, ["x"], { a: 1 }] })).not.toThrow();
  });

  test("usernames are quoted for SpiderFoot; other targets are not", () => {
    expect(spiderfootTarget("username", 'bob"by')).toBe('"bobby"');
    expect(spiderfootTarget("email", TARGET)).toBe(TARGET);
  });

  test("digest challenge parsing rejects non-MD5 and non-auth qop", () => {
    expect(parseDigestChallenge('Digest realm="r", nonce="n", qop="auth"')).toMatchObject({ realm: "r", nonce: "n", qop: "auth" });
    expect(parseDigestChallenge('Digest realm="r", nonce="n", algorithm="SHA-256"')).toBeNull();
    expect(parseDigestChallenge('Basic realm="r"')).toBeNull();
  });
});

describe("spiderfoot provider (fake SpiderFoot with digest auth)", () => {
  const orig = { ...env };
  let fake: Awaited<ReturnType<typeof startFake>>;
  let state: FakeState;

  const configure = (url: string) => {
    env.spiderfootBaseUrl = url;
    env.spiderfootUser = SF_USER;
    env.spiderfootPassword = SF_PASS;
    env.spiderfootPollMs = 10;
  };

  beforeEach(async () => {
    state = newState();
    fake = await startFake(state);
    configure(fake.url);
  });
  afterEach(async () => {
    Object.assign(env, orig);
    jest.restoreAllMocks();
    await new Promise((r) => fake.server.close(r));
  });

  test("ping with digest auth; wrong password fails", async () => {
    expect(await new SpiderFootClient().ping()).toBe(true);
    expect(await new SpiderFootClient(fake.url, SF_USER, "wrong-password").ping()).toBe(false);
  });

  test("polls until FINISHED, maps results, passes the external id, and always deletes the scan", async () => {
    state.statuses = ["STARTING", "RUNNING", "RUNNING", "FINISHED"];
    state.rows = [row("INTERNET_NAME", "example.com")];
    const ids: string[] = [];
    const result = await new SpiderFootProvider(new SpiderFootClient(), 10).run({ ...ctx(), onExternalScanId: (id) => ids.push(id) });
    expect(ids).toEqual(["ABC123"]);
    expect(state.calls.filter((c) => c === "/scanstatus").length).toBeGreaterThanOrEqual(4);
    expect(state.calls).toContain("/scaneventresults");
    expect(state.deleted).toBe(true);
    expect(result.entities.map((e) => e.value)).toContain("example.com");
    const form = new URLSearchParams(state.bodies[0]);
    // SpiderFoot matches module groups case-sensitively ("Passive"); lowercase selects no modules
    expect(form.get("usecase")).toBe("Passive");
    expect(form.get("scanname")).not.toContain("victim");
    expect(form.get("modulelist")).toBe("sfp_gravatar,sfp_myspace,sfp_pgp");
  });

  test("soft runtime limit: stops SpiderFoot, keeps the partial results and still deletes the scan", async () => {
    state.statuses = ["RUNNING"]; // never finishes on its own
    state.rows = [row("INTERNET_NAME", "partial.example.com")];
    const result = await new SpiderFootProvider(new SpiderFootClient(), 10, 40).run(ctx());
    expect(state.stopped).toBe(true);
    expect(state.calls.indexOf("/scaneventresults")).toBeGreaterThan(state.calls.indexOf("/stopscan"));
    expect(state.deleted).toBe(true);
    expect(result.entities.map((e) => e.value)).toContain("partial.example.com");
  });

  test("each input type sends its own short module list", async () => {
    for (const [inputType, modules] of Object.entries(SPIDERFOOT_MODULES)) {
      state.bodies = [];
      state.statuses = ["FINISHED"];
      await new SpiderFootProvider(new SpiderFootClient(), 10).run({ ...ctx(), inputType: inputType as "email" });
      expect(new URLSearchParams(state.bodies[0]).get("modulelist")).toBe(modules.join(","));
      expect(modules.length).toBeLessThanOrEqual(8);
      expect(modules).not.toContain("sfp_accounts");
    }
  });

  test("abort calls stopscan, waits for ABORTED, then deletes", async () => {
    state.statuses = ["RUNNING"];
    const ac = new AbortController();
    const p = new SpiderFootProvider(new SpiderFootClient(), 10).run(ctx(ac.signal));
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toBeInstanceOf(ProviderError);
    expect(state.stopped).toBe(true);
    const stopIdx = state.calls.indexOf("/stopscan");
    const delIdx = state.calls.indexOf("/scandelete");
    expect(stopIdx).toBeGreaterThan(-1);
    expect(delIdx).toBeGreaterThan(stopIdx);
  });

  test("a failed SpiderFoot scan is still deleted", async () => {
    state.statuses = ["RUNNING", "ERROR-FAILED"];
    await expect(new SpiderFootProvider(new SpiderFootClient(), 10).run(ctx())).rejects.toThrow("SpiderFoot scan failed");
    expect(state.deleted).toBe(true);
  });

  test("an ERROR start response fails safely", async () => {
    state.startResponse = ["ERROR", `Invalid target ${TARGET}`];
    const err = await new SpiderFootProvider(new SpiderFootClient(), 10).run(ctx()).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toBe("SpiderFoot could not start the scan");
  });
});

describe("spiderfoot through the scan API", () => {
  const orig = { ...env };
  let fake: Awaited<ReturnType<typeof startFake>>;
  let state: FakeState;

  const waitForScan = async (token: string, scanId: string, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await request(app).get(`/api/scans/${scanId}`).set("Authorization", `Bearer ${token}`);
      if (res.status === 200 && ["completed", "failed"].includes(res.body.status)) return res.body;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("scan did not finish in time");
  };
  const setup = async (email: string) => {
    const token = (await registerAndLogin(email)).loginRes.body.accessToken as string;
    const inv = await request(app).post("/api/investigations").set("Authorization", `Bearer ${token}`)
      .send({ label: "SF", inputType: "email", inputValue: TARGET, consent: true });
    expect(inv.status).toBe(201);
    return { token, invId: inv.body._id as string };
  };
  const runScan = async (token: string, invId: string) => {
    const s = await request(app).post(`/api/investigations/${invId}/scan`).set("Authorization", `Bearer ${token}`);
    expect(s.status).toBe(202);
    return waitForScan(token, s.body.scanId);
  };

  beforeEach(async () => {
    state = newState();
    fake = await startFake(state);
    env.scanProviders = ["spiderfoot"];
    env.spiderfootBaseUrl = fake.url;
    env.spiderfootUser = SF_USER;
    env.spiderfootPassword = SF_PASS;
    env.spiderfootPollMs = 10;
  });
  afterEach(async () => {
    Object.assign(env, orig);
    jest.restoreAllMocks();
    await new Promise((r) => fake.server.close(r));
  });

  test("re-scan dedupes, stale spiderfoot findings are removed, other sources survive, externalScanId stored, nothing sensitive logged", async () => {
    const logged: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      jest.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
    }
    const { token, invId } = await setup("sf1@example.com");
    const now = new Date();
    const otherEntity = await Entity.create({ investigationId: invId, type: "email", value: "other@example.com", normalizedValue: "other@example.com", confidence: 1, metadata: {}, firstSeenAt: now, lastSeenAt: now });
    await Finding.create({ investigationId: invId, entityId: otherEntity._id, category: "breach", severity: "high", title: "manual", source: "hibp", sourceUrl: "https://example.com/x", confidence: 0.9, discoveredAt: new Date(), rawReference: "manual-1" });

    state.rows = [
      row("ACCOUNT_EXTERNAL_OWNED", "GitHub\n<SFURL>https://github.com/vp</SFURL>", TARGET, "sfp_accounts"),
      row("EMAILADDR_COMPROMISED", `${TARGET} [BreachOne]`, TARGET, "sfp_haveibeenpwned", { risk: 50 }),
    ];
    const s1 = await runScan(token, invId);
    expect(s1.status).toBe("completed");
    expect(await Finding.countDocuments({ investigationId: invId, source: /^spiderfoot:/ })).toBe(2);
    const scanDoc = await Scan.findById(s1.id).lean();
    expect(scanDoc!.externalScanId).toBe("ABC123");

    state.statuses = ["RUNNING", "FINISHED"];
    const s2 = await runScan(token, invId);
    expect(s2.status).toBe("completed");
    expect(await Finding.countDocuments({ investigationId: invId, source: /^spiderfoot:/ })).toBe(2);
    expect(await Entity.countDocuments({ investigationId: invId, type: "profile" })).toBe(1);

    state.statuses = ["FINISHED"];
    state.rows = [row("ACCOUNT_EXTERNAL_OWNED", "GitHub\n<SFURL>https://github.com/vp</SFURL>", TARGET, "sfp_accounts")];
    await runScan(token, invId);
    expect(await Finding.countDocuments({ investigationId: invId, source: /^spiderfoot:/ })).toBe(1);
    expect(await Finding.countDocuments({ investigationId: invId, source: "hibp" })).toBe(1);

    const all = logged.join("\n");
    for (const s of [TARGET, SF_PASS, SF_USER, "BreachOne", "github.com/vp"]) expect(all).not.toContain(s);
  }, 30000);

  test("unreachable SpiderFoot fails the scan with a safe message", async () => {
    env.spiderfootBaseUrl = "http://127.0.0.1:1";
    const { token, invId } = await setup("sf2@example.com");
    const s = await runScan(token, invId);
    expect(s.status).toBe("failed");
    expect(s.error).toBe("SpiderFoot unreachable");
  }, 15000);

  test("missing SpiderFoot settings fail the scan with a safe message", async () => {
    env.spiderfootPassword = "";
    const { token, invId } = await setup("sf3@example.com");
    const s = await runScan(token, invId);
    expect(s.status).toBe("failed");
    expect(s.error).toBe("SpiderFoot is not configured");
  });

  test("GET /admin/sources: spiderfoot configured only when env is set and /ping answers", async () => {
    const now = new Date();
    const user = await User.create({ email: "sfadmin@example.com", passwordHash: "x", role: "admin", mfaEnabled: false, createdAt: now, lastLoginAt: now });
    const session = await Session.create({ userId: user._id, currentJti: "j", usedJtis: [], revoked: false, expiresAt: new Date(Date.now() + 3600000) });
    const token = makeAccessToken({ sub: user._id.toString(), role: "admin", sessionId: session._id.toString() });
    const sf = async () => (await request(app).get("/api/admin/sources").set("Authorization", `Bearer ${token}`)).body.sources.find((s: any) => s.name === "spiderfoot");

    expect(await sf()).toEqual({ name: "spiderfoot", configured: true });
    env.spiderfootBaseUrl = "http://127.0.0.1:1";
    expect(await sf()).toEqual({ name: "spiderfoot", configured: false });
    env.spiderfootBaseUrl = "";
    expect(await sf()).toEqual({ name: "spiderfoot", configured: false });
  });
});
