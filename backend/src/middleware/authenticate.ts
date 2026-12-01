import { NextFunction, Request, Response } from "express";
import { Session, User } from "../models";
import { verifyAccessToken } from "../utils/auth";

export const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const claims = verifyAccessToken(token);
    if (!claims.sub || !claims.sessionId) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const session = await Session.findById(claims.sessionId);
    if (!session || session.revoked || session.expiresAt.getTime() <= Date.now()) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    if (session.userId.toString() !== claims.sub) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    const user = await User.findById(claims.sub);
    if (!user) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }

    req.user = {
      id: user._id.toString(),
      role: String(user.role),
      sessionId: session._id.toString(),
    };

    next();
  } catch {
    res.status(401).json({ message: "Unauthorized" });
  }
};
