import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { authenticate } from "../src/middleware/authenticate";
import { requireRole } from "../src/middleware/requireRole";

export const app = createApp();

export const registerAndLogin = async (email = "user@example.com", password = "password123456") => {
  const agent = request.agent(app);
  const registerRes = await agent.post("/api/auth/register").send({ email, password });
  const loginRes = await agent.post("/api/auth/login").send({ email, password });
  return { agent, registerRes, loginRes };
};

export const getRefreshCookie = (res: request.Response): string | undefined => {
  const cookies = res.headers["set-cookie"];
  if (!cookies) return undefined;
  const arr = Array.isArray(cookies) ? cookies : [cookies];
  return arr.find((c) => c.startsWith("refreshToken="));
};

export const makeAccessToken = (claims: Record<string, unknown>, secret = env.jwtAccessSecret, options: jwt.SignOptions = {}) => {
  return jwt.sign(claims, secret, { algorithm: "HS256", issuer: "shadowtrace-api", audience: "shadowtrace-web", expiresIn: "15m", ...options });
};

export const roleTestApp = () => {
  const a = express();
  a.get("/admin-only", authenticate, requireRole("admin"), (_req, res) => res.status(200).json({ ok: true }));
  return a;
};
