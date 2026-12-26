import { createHash } from "node:crypto";
import { env } from "../config/env";
import { normalizeValue } from "../services/graph.service";
import { ProviderContext, ProviderEdge, ProviderEntity, ProviderFinding, ProviderResult, ScanProvider } from "./provider";

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (ms <= 0) {
      resolve();
      return;
    }
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

const entityRef = (type: string, value: string): string => `${type}:${normalizeValue(type, value)}`;

const pick = (hex: string, offset: number, count: number): number => parseInt(hex.slice(offset, offset + count), 16);

export class SyntheticProvider implements ScanProvider {
  name = "synthetic";
  findingSource = "synthetic-scan";

  supports(_inputType: "email" | "username" | "domain"): boolean {
    return true;
  }

  async run(ctx: ProviderContext): Promise<ProviderResult> {
    if (!env.scanProviders.includes("synthetic")) {
      throw new Error("provider not available");
    }

    await wait(env.syntheticScanDelayMs, ctx.signal);

    const normalized = normalizeValue(ctx.inputType, ctx.inputValue);
    const digest = sha256(`${ctx.inputType}:${normalized}`);
    const a = pick(digest, 0, 2);
    const b = pick(digest, 2, 2);
    const c = pick(digest, 4, 2);
    const ipLast = (pick(digest, 6, 2) % 254) + 1;
    const tag = digest.slice(0, 8);
    const scanId = digest.slice(8, 14);

    const seedRef = entityRef(ctx.inputType, normalized);
    const username = `syn_${tag}`;
    const username2 = `syn_${tag}_${a % 97}`;
    const domain = `${tag}.example.com`;
    const ip = `192.0.2.${ipLast}`;
    const profile1 = `https://profiles.example.com/${username}`;
    const profile2 = `https://profiles.example.org/${username2}`;
    const profile3 = `https://profiles.example.net/${username}-${scanId}`;
    const breachValue = `SyntheticBreach-${tag}`;

    const entities: ProviderEntity[] = [
      { type: ctx.inputType, value: normalized, confidence: 1 },
      { type: "username", value: username, confidence: 0.92 },
      { type: "username", value: username2, confidence: 0.88 },
      { type: "domain", value: domain, confidence: 0.9 },
      { type: "ip", value: ip, confidence: 0.78 },
      { type: "profile", value: profile1, confidence: 0.86 },
      { type: "profile", value: profile2, confidence: 0.83 },
      { type: "breach", value: breachValue, confidence: 0.9 },
    ];

    const edges: ProviderEdge[] = [];
    const findings: ProviderFinding[] = [];

    const usernameRef = entityRef("username", username);
    const username2Ref = entityRef("username", username2);
    const domainRef = entityRef("domain", domain);
    const ipRef = entityRef("ip", ip);
    const profile1Ref = entityRef("profile", profile1);
    const profile2Ref = entityRef("profile", profile2);
    const breachRef = entityRef("breach", breachValue);

    if (ctx.inputType === "email") {
      edges.push({ fromRef: seedRef, toRef: usernameRef, relationship: "USES_EMAIL", confidence: 0.91 });
      edges.push({ fromRef: seedRef, toRef: username2Ref, relationship: "USES_EMAIL", confidence: 0.84 });
    } else if (ctx.inputType === "username") {
      edges.push({ fromRef: seedRef, toRef: domainRef, relationship: "MENTIONS", confidence: 0.72 });
    } else {
      edges.push({ fromRef: usernameRef, toRef: seedRef, relationship: "OWNS_DOMAIN", confidence: 0.86 });
    }

    edges.push({ fromRef: usernameRef, toRef: profile1Ref, relationship: "HAS_PROFILE", confidence: 0.89, evidenceKey: "profile-1" });
    edges.push({ fromRef: username2Ref, toRef: profile2Ref, relationship: "HAS_PROFILE", confidence: 0.85, evidenceKey: "profile-2" });
    edges.push({ fromRef: usernameRef, toRef: domainRef, relationship: ctx.inputType === "domain" ? "OWNS_DOMAIN" : "MENTIONS", confidence: 0.74 });
    edges.push({ fromRef: domainRef, toRef: ipRef, relationship: "RESOLVES_TO", confidence: 0.8 });
    edges.push({ fromRef: seedRef, toRef: breachRef, relationship: "FOUND_IN_BREACH", confidence: 0.93, evidenceKey: "breach-1" });

    findings.push({
      entityRef: breachRef,
      category: "breach",
      severity: "high",
      title: `Synthetic breach exposure for ${normalized}`,
      sourceUrl: `https://breaches.example.com/${tag}`,
      confidence: 0.93,
      key: "breach-1",
    });
    findings.push({
      entityRef: profile1Ref,
      category: "exposure",
      severity: "medium",
      title: `Synthetic public profile for ${username}`,
      sourceUrl: profile1,
      confidence: 0.86,
      key: "profile-1",
    });

    if (ctx.inputType === "email" || b % 2 === 0) {
      findings.push({
        entityRef: domainRef,
        category: "infrastructure",
        severity: "low",
        title: `Synthetic domain association ${domain}`,
        sourceUrl: `https://${domain}`,
        confidence: 0.74,
        key: "domain-1",
      });
    }
    if (c % 2 === 0) {
      findings.push({
        entityRef: ipRef,
        category: "infrastructure",
        severity: "medium",
        title: `Synthetic infrastructure IP ${ip}`,
        sourceUrl: `https://infra.example.net/${ip}`,
        confidence: 0.72,
        key: "ip-1",
      });
    }

    if (ctx.scanNumber >= 2) {
      const profile3Ref = entityRef("profile", profile3);
      entities.push({ type: "profile", value: profile3, confidence: 0.81 });
      edges.push({ fromRef: username2Ref, toRef: profile3Ref, relationship: "HAS_PROFILE", confidence: 0.81, evidenceKey: "profile-3" });
      findings.push({
        entityRef: profile3Ref,
        category: "exposure",
        severity: "low",
        title: `New synthetic profile observed for ${username2}`,
        sourceUrl: profile3,
        confidence: 0.81,
        key: "profile-3",
      });
      // deterministic drop: remove one base finding
      const dropKey = b % 2 === 0 ? "domain-1" : "ip-1";
      const idx = findings.findIndex((f) => f.key === dropKey);
      if (idx >= 0) findings.splice(idx, 1);
      if (dropKey === "ip-1" && !findings.some((f) => f.key === "domain-1") && (ctx.inputType === "email" || b % 2 === 0)) {
        findings.push({
          entityRef: domainRef,
          category: "infrastructure",
          severity: "low",
          title: `Synthetic domain association ${domain}`,
          sourceUrl: `https://${domain}`,
          confidence: 0.74,
          key: "domain-1",
        });
      }
    }

    // dedupe by ref/key while keeping deterministic order
    const seenEntities = new Set<string>();
    const dedupEntities = entities.filter((e) => {
      const ref = entityRef(e.type, e.value);
      if (seenEntities.has(ref)) return false;
      seenEntities.add(ref);
      return true;
    });
    const seenEdges = new Set<string>();
    const dedupEdges = edges.filter((e) => {
      const k = `${e.fromRef}|${e.toRef}|${e.relationship}`;
      if (seenEdges.has(k)) return false;
      seenEdges.add(k);
      return true;
    });
    const seenFindings = new Set<string>();
    const dedupFindings = findings.filter((f) => {
      if (seenFindings.has(f.key)) return false;
      seenFindings.add(f.key);
      return true;
    });

    return { entities: dedupEntities, edges: dedupEdges, findings: dedupFindings };
  }
}
