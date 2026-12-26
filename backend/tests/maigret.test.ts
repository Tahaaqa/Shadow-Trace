import http from "node:http";
import { AddressInfo } from "node:net";
import request from "supertest";
import { app, registerAndLogin } from "./helpers";
import { env } from "../src/config/env";
import { Edge, Entity, Event, Finding } from "../src/models";
import { MaigretProvider, mapMaigretFound } from "../src/providers/maigret.provider";
import { SpiderFootProvider } from "../src/providers/spiderfoot.provider";

const USER = "jane.doe-42";

interface WrapperState { status: number; body: unknown; bodies: unknown[]; delayMs: number; inFlight: number; maxInFlight: number }

const startWrapper = async (state: WrapperState) => {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      state.bodies.push(JSON.parse(raw || "null"));
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      await new Promise((r) => setTimeout(r, state.delayMs));
      state.inFlight--;
      res.writeHead(state.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(state.body));
    });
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

const setup = async (email: string, inputValue = USER) => {
  const token = (await registerAndLogin(email)).loginRes.body.accessToken as string;
  const inv = await request(app).post("/api/investigations").set("Authorization", `Bearer ${token}`)
    .send({ label: "Maigret", inputType: "username", inputValue, consent: true });
  expect(inv.status).toBe(201);
  return { token, invId: inv.body._id as string };
};

const startScan = async (token: string, invId: string) => {
  const s = await request(app).post(`/api/investigations/${invId}/scan`).set("Authorization", `Bearer ${token}`);
  expect(s.status).toBe(202);
  return s.body.scanId as string;
};

const ctx = () => ({ investigationId: "i", inputType: "username" as const, inputValue: USER, scanNumber: 1, signal: new AbortController().signal });

describe("maigret mapping", () => {
  test("drops sensitive tags and non-http(s) URLs; everything is 0.55 'possible'", () => {
    const r = mapMaigretFound(USER, {
      found: [
        { site: "GitHub", url: "https://github.com/jane.doe-42", tags: ["coding"] },
        { site: "DateSite", url: "https://date.example/jane", tags: ["Dating"] },
        { site: "Adult", url: "https://adult.example/jane", tags: ["porn", "social"] },
        { site: "Health", url: "https://health.example/jane", tags: ["medicine"] },
        { site: "Js", url: "javascript:alert(1)", tags: [] },
        { site: "Ftp", url: "ftp://files.example/jane", tags: [] },
        { site: "Creds", url: "https://u:p@example.com/jane", tags: [] },
        { site: "GitHub", url: "https://github.com/dupe", tags: [] },
        { site: 1, url: "https://x.example" },
        null,
      ],
    });
    expect(r.findings.map((f) => f.key)).toEqual(["GitHub"]);
    expect(r.findings[0]).toMatchObject({ category: "exposure", confidence: 0.55, source: "maigret", title: "Possible account on GitHub (unverified username match)" });
    expect(r.entities.filter((e) => e.type === "profile")).toEqual([{ type: "profile", value: "https://github.com/jane.doe-42", confidence: 0.55 }]);
    expect(r.edges).toEqual([expect.objectContaining({ relationship: "HAS_PROFILE", confidence: 0.55 })]);
    expect(mapMaigretFound(USER, "garbage").findings).toEqual([]);
  });

  test("supports usernames only", () => {
    const p = new MaigretProvider();
    expect(p.supports("username")).toBe(true);
    expect(p.supports("email")).toBe(false);
    expect(p.supports("domain")).toBe(false);
  });
});

describe("maigret provider (fake wrapper)", () => {
  const orig = { ...env, scanProviders: [...env.scanProviders] };
  let wrapper: Awaited<ReturnType<typeof startWrapper>>;
  let state: WrapperState;

  beforeEach(async () => {
    state = { status: 200, body: { found: [{ site: "GitHub", url: "https://github.com/jane.doe-42", tags: ["coding"] }] }, bodies: [], delayMs: 0, inFlight: 0, maxInFlight: 0 };
    wrapper = await startWrapper(state);
    env.maigretBaseUrl = wrapper.url;
    env.scanProviders = ["maigret"];
    env.scanTimeoutMs = 30000;
  });
  afterEach(async () => {
    Object.assign(env, orig, { scanProviders: [...orig.scanProviders] });
    jest.restoreAllMocks();
    await new Promise((r) => wrapper.server.close(r));
  });

  test("sends only the seed username; a username the wrapper would reject is never sent", async () => {
    await new MaigretProvider().run(ctx());
    expect(state.bodies).toEqual([{ username: USER }]);
    await expect(new MaigretProvider().run({ ...ctx(), inputValue: "a b" })).rejects.toThrow("username format not supported by Maigret");
    expect(state.bodies).toHaveLength(1);
  });

  test("wrapper errors map to safe messages", async () => {
    for (const [status, msg] of [[429, "Maigret busy"], [504, "Maigret lookup timed out"], [502, "Maigret lookup failed"]] as const) {
      state.status = status;
      await expect(new MaigretProvider().run(ctx())).rejects.toThrow(msg);
    }
    env.maigretBaseUrl = "http://127.0.0.1:1";
    await expect(new MaigretProvider().run(ctx())).rejects.toThrow("Maigret unreachable");
  });

  test("one lookup at a time: a concurrent scan skips Maigret as busy", async () => {
    state.delayMs = 400;
    const a = await setup("m1@example.com", "first_user");
    const b = await setup("m2@example.com", "second_user");
    const s1 = await startScan(a.token, a.invId);
    await new Promise((r) => setTimeout(r, 100));
    const s2 = await startScan(b.token, b.invId);
    const [r1, r2] = await Promise.all([waitForScan(a.token, s1), waitForScan(b.token, s2)]);
    expect(r1.status).toBe("completed");
    expect(r2.status).toBe("failed");
    expect(r2.error).toBe("No source available for this input");
    const skipped = await Event.findOne({ investigationId: b.invId, type: "PROVIDER_SKIPPED", "payload.provider": "maigret" }).lean();
    expect(skipped!.payload.reason).toBe("provider busy");
    expect(state.maxInFlight).toBe(1);
  });

  test("a profile URL also found by SpiderFoot is one entity; Maigret keeps its own 0.55 finding", async () => {
    env.scanProviders = ["spiderfoot", "maigret"];
    jest.spyOn(SpiderFootProvider.prototype, "run").mockResolvedValue({
      entities: [{ type: "username", value: USER, confidence: 1 }, { type: "profile", value: "https://github.com/jane.doe-42/", confidence: 0.8 }],
      edges: [{ fromRef: "profile:https://github.com/jane.doe-42", toRef: `username:${USER}`, relationship: "DISCOVERED_FROM", confidence: 0.8 }],
      findings: [{ entityRef: "profile:https://github.com/jane.doe-42", category: "exposure", severity: "low", title: "Public account: GitHub", sourceUrl: "https://github.com/jane.doe-42", confidence: 0.8, key: "sf:1", source: "spiderfoot:sfp_accounts" }],
    });
    const { token, invId } = await setup("m3@example.com");
    const scan = await waitForScan(token, await startScan(token, invId));
    expect(scan.status).toBe("completed");

    const profiles = await Entity.find({ investigationId: invId, type: "profile" }).lean();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].confidence).toBe(0.8);
    const findings = await Finding.find({ investigationId: invId }).lean();
    expect(findings.map((f) => `${f.source}:${f.confidence}`).sort()).toEqual(["maigret:0.55", "spiderfoot:sfp_accounts:0.8"]);
    expect(findings.every((f) => String(f.entityId) === String(profiles[0]._id))).toBe(true);
    const maigretEdge = await Edge.findOne({ investigationId: invId, relationship: "HAS_PROFILE" }).lean();
    expect(maigretEdge!.confidence).toBeLessThan(0.6);
  });
});
