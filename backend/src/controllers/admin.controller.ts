import { Request, Response } from "express";
import mongoose from "mongoose";
import { AuditLog, User } from "../models";
import { writeAuditLog } from "../utils/audit";
import { SpiderFootClient, isSpiderFootConfigured } from "../providers/spiderfoot.provider";

const SOURCE_PING_TIMEOUT_MS = 2000;
import { AUDIT_DEFAULT_LIMIT, USERS_DEFAULT_LIMIT, parseAdminListQuery, roleSchema } from "../validators/admin.validators";

const isConfigured = (value: string | undefined): boolean => !!value && value !== "replace-me";

export const listUsers = async (req: Request, res: Response): Promise<void> => {
  const query = parseAdminListQuery(req.query, { defaultLimit: USERS_DEFAULT_LIMIT, allowAction: false });
  if (!query) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }
  const { page, limit, skip } = query;
  const [users, total] = await Promise.all([
    User.find({}, { passwordHash: 0 }).sort({ createdAt: -1 }).skip(skip).limit(limit),
    User.countDocuments(),
  ]);
  res.status(200).json({
    items: users.map((u) => ({
      id: u._id.toString(),
      email: u.email,
      role: u.role,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    })),
    page,
    limit,
    total,
  });
};

export const changeUserRole = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }
  const parsed = roleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }

  if (req.user!.id === id) {
    res.status(400).json({ message: "Cannot change your own role" });
    return;
  }

  const target = await User.findById(id);
  if (!target) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const nextRole = parsed.data.role;
  const currentRole = String(target.role);
  if (currentRole === nextRole) {
    res.status(200).json({ id: target._id.toString(), email: target.email, role: currentRole });
    return;
  }

  if (currentRole === "admin" && nextRole !== "admin") {
    const adminCount = await User.countDocuments({ role: "admin" });
    if (adminCount <= 1) {
      res.status(400).json({ message: "Cannot demote the last remaining admin" });
      return;
    }
  }

  target.role = nextRole;
  await target.save();

  await writeAuditLog("ROLE_CHANGED", req, {
    userId: req.user!.id,
    meta: { targetUserId: target._id.toString(), from: currentRole, to: nextRole },
  });

  res.status(200).json({ id: target._id.toString(), email: target.email, role: target.role });
};

export interface AuditLogDto {
  id: string;
  action: string;
  userId: string | null;
  ip: string;
  userAgent: string;
  meta: Record<string, unknown> | null;
  createdAt: Date | null;
}

/** Explicit DTO: never the raw document, _id or __v. */
export const toAuditLogDto = (doc: any): AuditLogDto => {
  const meta = doc?.meta;
  return {
    id: String(doc?._id ?? ""),
    action: String(doc?.action ?? ""),
    userId: doc?.userId ? String(doc.userId) : null,
    ip: String(doc?.ip ?? ""),
    userAgent: String(doc?.userAgent ?? ""),
    meta: meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null,
    createdAt: doc?.createdAt instanceof Date ? doc.createdAt : null,
  };
};

export const listAuditLogs = async (req: Request, res: Response): Promise<void> => {
  const query = parseAdminListQuery(req.query, { defaultLimit: AUDIT_DEFAULT_LIMIT, allowAction: true });
  if (!query) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }
  const { page, limit, skip, action } = query;
  const filter = action ? { action } : {};
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  res.status(200).json({ items: items.map(toAuditLogDto), page, limit, total });
};

export const getSources = async (_req: Request, res: Response): Promise<void> => {
  // SpiderFoot counts as configured only when its env is set AND it answers /ping within 2 s.
  const spiderfootConfigured = isSpiderFootConfigured()
    ? await new SpiderFootClient(undefined, undefined, undefined, SOURCE_PING_TIMEOUT_MS).ping(SOURCE_PING_TIMEOUT_MS)
    : false;
  const sources = [
    {
      name: "spiderfoot",
      configured: spiderfootConfigured === true,
    },
    {
      name: "intelowl",
      configured: isConfigured(process.env.INTELOWL_BASE_URL) && isConfigured(process.env.INTELOWL_API_KEY),
    },
    {
      name: "maigret",
      configured: isConfigured(process.env.MAIGRET_BASE_URL),
    },
    {
      name: "hibp",
      configured: isConfigured(process.env.HIBP_API_KEY),
    },
  ];
  res.status(200).json({ sources });
};
