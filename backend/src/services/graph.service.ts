import mongoose from "mongoose";
import { Edge, Entity, Investigation } from "../models";

export interface UpsertEntityInput {
  type: string;
  value: string;
  confidence: number;
  metadata?: Record<string, unknown>;
}

export interface UpsertEdgeInput {
  confidence: number;
  evidenceId?: string;
}

export interface UpsertStatus<T> {
  doc: T;
  created: boolean;
}

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && (error as { code?: number }).code === 11000;

export const normalizeValue = (type: string, value: string): string => {
  const trimmed = value.trim();
  if (type === "email" || type === "username" || type === "domain") {
    const lowered = trimmed.toLowerCase();
    return type === "domain" ? lowered.replace(/\.$/, "") : lowered;
  }

  if (type === "ip") {
    return trimmed;
  }

  if (type === "profile" || /^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      url.hash = "";
      url.protocol = url.protocol.toLowerCase();
      url.hostname = url.hostname.toLowerCase();
      if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
        url.pathname = url.pathname.replace(/\/+$/, "");
      }
      return url.toString();
    } catch {
      return trimmed;
    }
  }

  return trimmed;
};

const wasUpserted = (result: unknown): boolean => {
  if (!result || typeof result !== "object") return false;
  const r = result as Record<string, unknown>;
  const lastErrorObject = r.lastErrorObject as Record<string, unknown> | undefined;
  if (lastErrorObject && lastErrorObject.upserted) return true;
  if (r.upsertedCount === 1) return true;
  return false;
};

export const upsertEntityWithStatus = async (
  investigationId: string,
  input: UpsertEntityInput
): Promise<UpsertStatus<any>> => {
  if (input.confidence < 0 || input.confidence > 1) {
    throw new Error("confidence must be between 0 and 1");
  }

  const investigation = await Investigation.exists({ _id: investigationId });
  if (!investigation) {
    throw new Error("Investigation not found");
  }

  const now = new Date();
  const normalizedValue = normalizeValue(input.type, input.value);
  const filter = { investigationId, type: input.type, normalizedValue };
  const update = {
    $set: { lastSeenAt: now },
    $max: { confidence: input.confidence },
    $setOnInsert: {
      investigationId,
      type: input.type,
      value: input.value,
      normalizedValue,
      firstSeenAt: now,
      metadata: input.metadata ?? {},
    },
  };
  const options = {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
    includeResultMetadata: true,
  } as any;

  try {
    const result: any = await Entity.findOneAndUpdate(filter, update, options);
    const doc = result?.value ?? result;
    const created = wasUpserted(result);
    if (!doc) throw new Error("Failed to upsert entity");
    return { doc, created };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await Entity.findOne(filter);
      if (existing) return { doc: existing, created: false };
    }
    throw error;
  }
};

export const upsertEntity = async (investigationId: string, input: UpsertEntityInput) => {
  const { doc } = await upsertEntityWithStatus(investigationId, input);
  return doc;
};

export const upsertEdgeWithStatus = async (
  investigationId: string,
  fromEntityId: string,
  toEntityId: string,
  relationship: string,
  input: UpsertEdgeInput
): Promise<UpsertStatus<any>> => {
  if (input.confidence < 0 || input.confidence > 1) {
    throw new Error("confidence must be between 0 and 1");
  }
  if (fromEntityId.toString() === toEntityId.toString()) {
    throw new Error("self-edge not allowed");
  }

  const investigation = await Investigation.exists({ _id: investigationId });
  if (!investigation) {
    throw new Error("Investigation not found");
  }

  const entityCount = await Entity.countDocuments({
    _id: { $in: [fromEntityId, toEntityId] },
    investigationId,
  });
  if (entityCount !== 2) {
    throw new Error("Entities must belong to investigation");
  }

  const now = new Date();
  const filter = { investigationId, fromEntityId, toEntityId, relationship };
  const update: Record<string, unknown> = {
    $max: { confidence: input.confidence },
    $setOnInsert: {
      investigationId,
      fromEntityId,
      toEntityId,
      relationship,
      firstSeenAt: now,
    },
  };
  if (input.evidenceId) {
    update.$addToSet = { evidenceIds: new mongoose.Types.ObjectId(input.evidenceId) };
  }
  const options = {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
    includeResultMetadata: true,
  } as any;

  try {
    const result: any = await Edge.findOneAndUpdate(filter, update, options);
    const doc = result?.value ?? result;
    const created = wasUpserted(result);
    if (!doc) throw new Error("Failed to upsert edge");
    return { doc, created };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await Edge.findOne(filter);
      if (existing) return { doc: existing, created: false };
    }
    throw error;
  }
};

export const upsertEdge = async (
  investigationId: string,
  fromEntityId: string,
  toEntityId: string,
  relationship: string,
  input: UpsertEdgeInput
) => {
  const { doc } = await upsertEdgeWithStatus(investigationId, fromEntityId, toEntityId, relationship, input);
  return doc;
};
