import { Request, Response } from "express";
import mongoose from "mongoose";
import { Investigation } from "../models";
import { writeAuditLog } from "../utils/audit";
import { deleteInvestigationData } from "../utils/investigation";
import { createInvestigationSchema, parsePagination } from "../validators/investigation.validators";

const MAX_INVESTIGATIONS_PER_USER = 50;

const normalizeInput = (inputType: string, inputValue: string): string => {
  const trimmed = inputValue.trim();
  if (inputType === "email" || inputType === "domain") return trimmed.toLowerCase().replace(/\.$/, "");
  return trimmed;
};

export const createInvestigation = async (req: Request, res: Response): Promise<void> => {
  const parsed = createInvestigationSchema.safeParse(req.body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const message = first?.message || "Invalid request";
    const status = message === "You must confirm you own or are authorized to assess this target" ? 400 : 400;
    res.status(status).json({ message });
    return;
  }

  const ownerId = req.user!.id;
  const count = await Investigation.countDocuments({ ownerId });
  if (count >= MAX_INVESTIGATIONS_PER_USER) {
    res.status(409).json({ message: "Investigation limit reached (max 50 per user)" });
    return;
  }

  const { label, inputType, inputValue } = parsed.data;
  const now = new Date();
  const investigation = await Investigation.create({
    ownerId,
    label: label.trim(),
    inputType,
    inputValue: normalizeInput(inputType, inputValue),
    status: "created",
    createdAt: now,
    completedAt: now,
  });

  await writeAuditLog("INVESTIGATION_CREATED", req, {
    userId: ownerId,
    meta: { investigationId: investigation._id.toString(), inputType, consent: true },
  });

  res.status(201).json(investigation);
};

export const listInvestigations = async (req: Request, res: Response): Promise<void> => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 50);
  const ownerId = req.user!.id;
  const [items, total] = await Promise.all([
    Investigation.find({ ownerId }).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Investigation.countDocuments({ ownerId }),
  ]);
  res.status(200).json({ items, page, limit, total });
};

export const getInvestigation = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id });
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  res.status(200).json(investigation);
};

export const deleteInvestigation = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id });
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  if (investigation.status === "running") {
    res.status(409).json({ message: "Cannot delete investigation while a scan is running" });
    return;
  }

  await deleteInvestigationData(investigation._id.toString());
  await writeAuditLog("INVESTIGATION_DELETED", req, {
    userId: req.user!.id,
    meta: { investigationId: investigation._id.toString() },
  });

  res.status(204).send();
};
