import { Request, Response } from "express";
import { Session, User } from "../models";
import { writeAuditLog } from "../utils/audit";
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  newJti,
  refreshCookieOptions,
  signAccessToken,
  signRefreshToken,
  verifyPassword,
  verifyRefreshToken,
} from "../utils/auth";
import { loginSchema, registerSchema } from "../validators/auth.validators";

const refreshCookieName = "refreshToken";
const invalidCredentials = "Invalid credentials";

const clearRefreshCookie = (res: Response): void => {
  res.clearCookie(refreshCookieName, refreshCookieOptions());
};

export const register = async (req: Request, res: Response): Promise<void> => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const existing = await User.findOne({ email });
  if (existing) {
    res.status(409).json({ message: "Email already registered" });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const now = new Date();
  const user = await User.create({
    email,
    passwordHash,
    role: "investigator",
    mfaEnabled: false,
    createdAt: now,
    lastLoginAt: now,
  });

  res.status(201).json({ id: user._id.toString(), email: user.email, role: user.role });
};

export const login = async (req: Request, res: Response): Promise<void> => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(401).json({ message: invalidCredentials });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const user = await User.findOne({ email });

  if (!user) {
    await verifyPassword(parsed.data.password, DUMMY_PASSWORD_HASH);
    await writeAuditLog("LOGIN_FAILURE", req, { meta: { email } });
    res.status(401).json({ message: invalidCredentials });
    return;
  }

  const ok = await verifyPassword(parsed.data.password, String(user.passwordHash));
  if (!ok) {
    await writeAuditLog("LOGIN_FAILURE", req, { userId: user._id.toString(), meta: { email } });
    res.status(401).json({ message: invalidCredentials });
    return;
  }

  const jti = newJti();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const session = await Session.create({
    userId: user._id,
    currentJti: jti,
    usedJtis: [],
    revoked: false,
    expiresAt,
  });

  user.lastLoginAt = new Date();
  await user.save();

  const accessToken = signAccessToken({
    sub: user._id.toString(),
    role: String(user.role),
    sessionId: session._id.toString(),
  });
  const refreshToken = signRefreshToken({
    sub: user._id.toString(),
    sid: session._id.toString(),
    jti,
  });

  res.cookie(refreshCookieName, refreshToken, refreshCookieOptions());
  await writeAuditLog("LOGIN_SUCCESS", req, { userId: user._id.toString() });

  res.status(200).json({
    accessToken,
    user: { id: user._id.toString(), email: user.email, role: user.role },
  });
};

export const refresh = async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[refreshCookieName];
  if (typeof token !== "string" || !token) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  let claims;
  try {
    claims = verifyRefreshToken(token);
  } catch {
    clearRefreshCookie(res);
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  const { sub, sid, jti } = claims;
  if (!sub || !sid || !jti) {
    clearRefreshCookie(res);
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  const now = new Date();
  const nextJti = newJti();
  const rotated = await Session.findOneAndUpdate(
    { _id: sid, userId: sub, currentJti: jti, revoked: false, expiresAt: { $gt: now } },
    { $set: { currentJti: nextJti }, $push: { usedJtis: jti } },
    { new: true }
  );

  if (rotated) {
    const user = await User.findById(rotated.userId);
    if (!user) {
      clearRefreshCookie(res);
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const accessToken = signAccessToken({
      sub: user._id.toString(),
      role: String(user.role),
      sessionId: rotated._id.toString(),
    });
    const refreshToken = signRefreshToken({
      sub: user._id.toString(),
      sid: rotated._id.toString(),
      jti: nextJti,
    });

    res.cookie(refreshCookieName, refreshToken, refreshCookieOptions());
    await writeAuditLog("TOKEN_REFRESH", req, { userId: user._id.toString() });
    res.status(200).json({ accessToken });
    return;
  }

  const session = await Session.findById(sid);
  if (session && !session.revoked && session.expiresAt.getTime() > now.getTime() && session.usedJtis.includes(jti)) {
    session.revoked = true;
    await session.save();
    await writeAuditLog("REFRESH_REUSE_DETECTED", req, { userId: session.userId.toString() });
    clearRefreshCookie(res);
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  clearRefreshCookie(res);
  res.status(401).json({ message: "Unauthorized" });
};

export const logout = async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[refreshCookieName];
  if (typeof token === "string" && token) {
    try {
      const claims = verifyRefreshToken(token);
      if (claims.sid) {
        const session = await Session.findById(claims.sid);
        if (session && !session.revoked) {
          session.revoked = true;
          await session.save();
          await writeAuditLog("LOGOUT", req, { userId: session.userId.toString() });
        }
      }
    } catch {
      // ignore invalid token, still clear cookie
    }
  }

  clearRefreshCookie(res);
  res.status(204).send();
};

export const me = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  const user = await User.findById(req.user.id);
  if (!user) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  res.status(200).json({
    id: user._id.toString(),
    email: user.email,
    role: user.role,
  });
};
