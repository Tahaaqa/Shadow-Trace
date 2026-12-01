import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import jwt, { SignOptions } from "jsonwebtoken";
import { env } from "../config/env";
import { AccessTokenClaims, RefreshTokenClaims } from "../types/auth";

export const DUMMY_PASSWORD_HASH =
  "$2a$12$7EqJtq98hPqEX7fNZaFWoOHi4YB9XqOa5Y9v7GZ9d7lPqJp6v4S9e";

export const hashPassword = async (password: string): Promise<string> => {
  return bcrypt.hash(password, env.bcryptCost);
};

export const verifyPassword = async (password: string, hash: string): Promise<boolean> => {
  return bcrypt.compare(password, hash);
};

export const signAccessToken = (claims: { sub: string; role: string; sessionId: string }): string => {
  const options: SignOptions = {
    algorithm: "HS256",
    expiresIn: env.jwtAccessTtl as SignOptions["expiresIn"],
    issuer: "shadowtrace-api",
    audience: "shadowtrace-web",
  };
  return jwt.sign(claims, env.jwtAccessSecret, options);
};

export const signRefreshToken = (claims: { sub: string; sid: string; jti: string }): string => {
  const options: SignOptions = {
    algorithm: "HS256",
    expiresIn: env.jwtRefreshTtl as SignOptions["expiresIn"],
  };
  return jwt.sign(claims, env.jwtRefreshSecret, options);
};

export const verifyAccessToken = (token: string): AccessTokenClaims => {
  return jwt.verify(token, env.jwtAccessSecret, {
    algorithms: ["HS256"],
    issuer: "shadowtrace-api",
    audience: "shadowtrace-web",
  }) as AccessTokenClaims;
};

export const verifyRefreshToken = (token: string): RefreshTokenClaims => {
  return jwt.verify(token, env.jwtRefreshSecret, {
    algorithms: ["HS256"],
  }) as RefreshTokenClaims;
};

export const newJti = (): string => randomUUID();

export const refreshCookieOptions = () => ({
  httpOnly: true,
  sameSite: "strict" as const,
  secure: env.nodeEnv === "production",
  path: "/api/auth",
});
