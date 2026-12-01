import { Request, Response } from "express";
import { AuditLog, User } from "../models";
import { writeAuditLog } from "../utils/audit";
import { parseActionFilter, roleSchema } from "../validators/admin.validators";
import { parsePagination } from "../validators/investigation.validators";

const isConfigured = (value: string | undefined): boolean => !!value && value !== "replace-me";

export const listUsers = async (req: Request, res: Response): Promise<void> => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 100);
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

export const listAuditLogs = async (req: Request, res: Response): Promise<void> => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 100);
  const action = parseActionFilter(req.query as Record<string, unknown>);
  const filter = action ? { action } : {};
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    AuditLog.countDocuments(filter),
  ]);
  res.status(200).json({ items, page, limit, total });
};

export const getSources = async (_req: Request, res: Response): Promise<void> => {
  const sources = [
    {
      name: "spiderfoot",
      configured: isConfigured(process.env.SPIDERFOOT_BASE_URL) && isConfigured(process.env.SPIDERFOOT_API_KEY),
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
