import { Request } from "express";
import { AuditLog } from "../models";

export const writeAuditLog = async (
  action: string,
  req: Request,
  options?: { userId?: string; meta?: Record<string, unknown> }
): Promise<void> => {
  await AuditLog.create({
    userId: options?.userId,
    action,
    ip: req.ip || req.socket.remoteAddress || "unknown",
    userAgent: req.get("user-agent") || "unknown",
    meta: options?.meta,
    createdAt: new Date(),
  });
};
