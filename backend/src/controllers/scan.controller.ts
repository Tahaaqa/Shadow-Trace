import { Request, Response } from "express";
import mongoose from "mongoose";
import { Event, Investigation, Scan } from "../models";
import { startScan } from "../services/scan.service";

export const createScan = async (req: Request, res: Response): Promise<void> => {
  const investigationId = req.params.id;
  const result = await startScan(req.user!.id, investigationId, req);
  res.status(result.status).json(result.body);
};

export const getScanById = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const scan = await Scan.findById(id).lean();
  if (!scan) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: scan.investigationId, ownerId: req.user!.id })
    .select({ _id: 1 })
    .lean();
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  res.status(200).json({
    id: scan._id.toString(),
    investigationId: scan.investigationId.toString(),
    status: scan.status,
    startedAt: scan.startedAt,
    finishedAt: scan.finishedAt,
    error: scan.error,
  });
};

export const getInvestigationTimeline = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id }).select({ _id: 1 }).lean();
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const pageRaw = Number(req.query.page ?? 1);
  const limitRaw = Number(req.query.limit ?? 50);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limitBase = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 50;
  const limit = Math.min(limitBase, 100);
  const skip = (page - 1) * limit;
  const order = req.query.order === "asc" ? 1 : -1;
  const sort = { createdAt: order, _id: order } as const;

  const [items, total] = await Promise.all([
    Event.find({ investigationId: id }).sort(sort).skip(skip).limit(limit).lean(),
    Event.countDocuments({ investigationId: id }),
  ]);

  res.status(200).json({
    items: items.map((e) => ({
      id: e._id.toString(),
      type: e.type,
      payload: e.payload ?? {},
      createdAt: e.createdAt,
    })),
    page,
    limit,
    total,
  });
};
