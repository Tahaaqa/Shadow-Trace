import { createHash, randomBytes } from "node:crypto";

/**
 * Minimal HTTP Digest client (RFC 7616, MD5, qop "auth" or none), as used by SpiderFoot's
 * CherryPy auth_digest tool. No dependency: node:crypto + global fetch.
 * Never logs usernames, passwords, URLs or bodies.
 */

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

const md5 = (s: string): string => createHash("md5").update(s, "utf8").digest("hex");

/** Parses a `WWW-Authenticate: Digest ...` header. Returns null when it is not a usable MD5 digest challenge. */
export const parseDigestChallenge = (header: string | null | undefined): DigestChallenge | null => {
  if (typeof header !== "string") return null;
  const m = /^\s*Digest\s+(.*)$/i.exec(header);
  if (!m) return null;
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(m[1])) !== null) {
    params[match[1].toLowerCase()] = (match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
  }
  if (!params.realm || !params.nonce) return null;
  const algorithm = params.algorithm;
  if (algorithm && algorithm.toUpperCase() !== "MD5") return null;
  const qopList = (params.qop ?? "").split(",").map((q) => q.trim().toLowerCase()).filter(Boolean);
  if (qopList.length > 0 && !qopList.includes("auth")) return null;
  return {
    realm: params.realm,
    nonce: params.nonce,
    qop: qopList.includes("auth") ? "auth" : undefined,
    opaque: params.opaque,
    algorithm,
  };
};

const quote = (v: string): string => `"${v.replace(/(["\\])/g, "\\$1")}"`;

/** Builds the `Authorization: Digest ...` header value. */
export const buildDigestAuthorization = (opts: {
  username: string;
  password: string;
  method: string;
  uri: string;
  challenge: DigestChallenge;
  nc: number;
  cnonce: string;
}): string => {
  const { username, password, method, uri, challenge, cnonce } = opts;
  const ncHex = opts.nc.toString(16).padStart(8, "0");
  const ha1 = md5(`${username}:${challenge.realm}:${password}`);
  const ha2 = md5(`${method.toUpperCase()}:${uri}`);
  const response = challenge.qop
    ? md5(`${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:${challenge.qop}:${ha2}`)
    : md5(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [
    `username=${quote(username)}`,
    `realm=${quote(challenge.realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(uri)}`,
    `response=${quote(response)}`,
  ];
  if (challenge.algorithm) parts.push(`algorithm=${challenge.algorithm}`);
  if (challenge.opaque !== undefined) parts.push(`opaque=${quote(challenge.opaque)}`);
  if (challenge.qop) parts.push(`qop=${challenge.qop}`, `nc=${ncHex}`, `cnonce=${quote(cnonce)}`);
  return `Digest ${parts.join(", ")}`;
};

export interface DigestRequestInit {
  method?: "GET" | "POST";
  /** application/x-www-form-urlencoded body */
  form?: URLSearchParams;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** fetch() with Digest auth: reuses the last challenge, and answers a 401 challenge once. */
export class DigestClient {
  private challenge: DigestChallenge | null = null;
  private nc = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly username: string,
    private readonly password: string
  ) {}

  async fetch(pathAndQuery: string, init: DigestRequestInit = {}): Promise<Response> {
    const method = init.method ?? "GET";
    const url = `${this.baseUrl}${pathAndQuery}`;
    const uri = new URL(url).pathname + new URL(url).search;

    const send = (authorization?: string): Promise<Response> => {
      const headers: Record<string, string> = { ...(init.headers ?? {}) };
      if (authorization) headers.Authorization = authorization;
      if (init.form) headers["Content-Type"] = "application/x-www-form-urlencoded";
      return fetch(url, { method, headers, body: init.form ? init.form.toString() : undefined, signal: init.signal, redirect: "manual" });
    };
    const authFor = (challenge: DigestChallenge) => {
      this.nc += 1;
      return buildDigestAuthorization({
        username: this.username,
        password: this.password,
        method,
        uri,
        challenge,
        nc: this.nc,
        cnonce: randomBytes(8).toString("hex"),
      });
    };

    let res = await send(this.challenge ? authFor(this.challenge) : undefined);
    if (res.status !== 401) return res;

    const challenge = parseDigestChallenge(res.headers.get("www-authenticate"));
    await res.body?.cancel().catch(() => undefined);
    if (!challenge) return res;
    this.challenge = challenge;
    this.nc = 0;
    res = await send(authFor(challenge));
    return res;
  }
}
