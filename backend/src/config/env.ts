import dotenv from "dotenv";

dotenv.config();

const asInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseList = (value: string | undefined, fallback: string[]): string[] => {
  const items = (value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return items.length > 0 ? Array.from(new Set(items)) : fallback;
};

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: asInt(process.env.PORT, 3000),
  mongodbUri: process.env.MONGODB_URI || "mongodb://mongodb:27017/shadowtrace",
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET || "",
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || "",
  jwtAccessTtl: process.env.JWT_ACCESS_TTL || "15m",
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL || "7d",
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:4200",
  authRateLimitMax: asInt(process.env.AUTH_RATE_LIMIT_MAX, 10),
  authRateLimitWindowMs: asInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS, 900000),
  bcryptCost: asInt(process.env.BCRYPT_COST, 12),
  apiRateLimitMax: asInt(process.env.API_RATE_LIMIT_MAX, 300),
  apiRateLimitWindowMs: asInt(process.env.API_RATE_LIMIT_WINDOW_MS, 900000),
  // comma list; tests set "synthetic" (tests/env.ts)
  scanProviders: parseList(process.env.SCAN_PROVIDERS, ["spiderfoot", "xposedornot", "maigret"]),
  scanDailyLimit: asInt(process.env.SCAN_DAILY_LIMIT, 20),
  scanTimeoutMs: asInt(process.env.SCAN_TIMEOUT_MS, 30000),
  syntheticScanDelayMs: Math.max(0, Number(process.env.SYNTHETIC_SCAN_DELAY_MS ?? 1500)),
  spiderfootBaseUrl: (process.env.SPIDERFOOT_BASE_URL || "").replace(/\/+$/, ""),
  spiderfootUser: process.env.SPIDERFOOT_USER || "",
  spiderfootPassword: process.env.SPIDERFOOT_PASSWORD || "",
  spiderfootUsecase: process.env.SPIDERFOOT_USECASE || "passive",
  /** Soft limit: after this SpiderFoot is stopped and the results found so far are kept. */
  spiderfootMaxRuntimeMs: asInt(process.env.SPIDERFOOT_MAX_RUNTIME_MS, 150000),
  /** Hard limit for the whole provider run (must leave time to stop and fetch after the soft limit). */
  spiderfootTimeoutMs: asInt(process.env.SPIDERFOOT_TIMEOUT_MS, 240000),
  spiderfootPollMs: asInt(process.env.SPIDERFOOT_POLL_MS, 5000),
  spiderfootRequestTimeoutMs: asInt(process.env.SPIDERFOOT_REQUEST_TIMEOUT_MS, 15000),
  spiderfootMaxConcurrent: asInt(process.env.SPIDERFOOT_MAX_CONCURRENT, 2),
  xposedornotBaseUrl: (process.env.XPOSEDORNOT_BASE_URL || "https://api.xposedornot.com").replace(/\/+$/, ""),
  // documented free limits for /v1/breach-analytics: 2/s, 25/hour, 100/day per IP; stay below them
  xposedornotHourlyCap: asInt(process.env.XPOSEDORNOT_HOURLY_CAP, 20),
  xposedornotDailyCap: asInt(process.env.XPOSEDORNOT_DAILY_CAP, 80),
  xposedornotMinIntervalMs: asInt(process.env.XPOSEDORNOT_MIN_INTERVAL_MS, 1000),
  xposedornotTimeoutMs: asInt(process.env.XPOSEDORNOT_TIMEOUT_MS, 20000),
  maigretBaseUrl: (process.env.MAIGRET_BASE_URL || "").replace(/\/+$/, ""),
  // a little above the wrapper's own 120 s hard timeout
  maigretTimeoutMs: asInt(process.env.MAIGRET_TIMEOUT_MS, 60000),
};

/** Provider names SCAN_PROVIDERS may contain. */
export const KNOWN_PROVIDERS = ["synthetic", "spiderfoot", "xposedornot", "maigret"] as const;

/** Only passive SpiderFoot modules may run: active modules touch the target directly. */
export const ALLOWED_SPIDERFOOT_USECASES = ["passive"] as const;

export const validateEnv = (): void => {
  const secrets: Array<[string, string]> = [
    ["JWT_ACCESS_SECRET", env.jwtAccessSecret],
    ["JWT_REFRESH_SECRET", env.jwtRefreshSecret],
  ];

  for (const [name, value] of secrets) {
    if (!value || value.length < 32 || value === "replace-me") {
      throw new Error(`${name} must be set, at least 32 characters, and not "replace-me"`);
    }
  }

  const unknown = env.scanProviders.filter((p) => !(KNOWN_PROVIDERS as readonly string[]).includes(p));
  if (unknown.length > 0) {
    throw new Error(`SCAN_PROVIDERS contains unknown providers: ${unknown.join(", ")}`);
  }
  if (!(ALLOWED_SPIDERFOOT_USECASES as readonly string[]).includes(env.spiderfootUsecase)) {
    throw new Error('SPIDERFOOT_USECASE must be "passive"');
  }
  if (env.spiderfootMaxRuntimeMs + 30000 > env.spiderfootTimeoutMs) {
    throw new Error("SPIDERFOOT_TIMEOUT_MS must be at least SPIDERFOOT_MAX_RUNTIME_MS + 30000");
  }
  // the SpiderFoot passwd file is "user:password" per line
  if (env.spiderfootUser && !/^[A-Za-z0-9._-]{1,64}$/.test(env.spiderfootUser)) {
    throw new Error("SPIDERFOOT_USER may only contain letters, digits, dot, underscore and hyphen");
  }
  if (env.spiderfootPassword && /[\r\n]/.test(env.spiderfootPassword)) {
    throw new Error("SPIDERFOOT_PASSWORD must not contain line breaks");
  }
};
