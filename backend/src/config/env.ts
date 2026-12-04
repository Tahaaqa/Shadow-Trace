import dotenv from "dotenv";

dotenv.config();

const asInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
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
  scanProvider: process.env.SCAN_PROVIDER || "synthetic",
  scanDailyLimit: asInt(process.env.SCAN_DAILY_LIMIT, 20),
  scanTimeoutMs: asInt(process.env.SCAN_TIMEOUT_MS, 30000),
  syntheticScanDelayMs: Math.max(0, Number(process.env.SYNTHETIC_SCAN_DELAY_MS ?? 1500)),
};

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
};
