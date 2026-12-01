import { Request, Response } from "express";
import mongoose from "mongoose";
import { Edge, Entity, Finding, Investigation } from "../models";
import { normalizeValue } from "../services/graph.service";

const toObjectId = (id: string) => new mongoose.Types.ObjectId(id);

const sanitizeNode = (node: any, degree: number, warning: boolean) => ({
  id: node._id.toString(),
  type: node.type,
  value: node.value,
  confidence: node.confidence,
  firstSeenAt: node.firstSeenAt,
  lastSeenAt: node.lastSeenAt,
  degree,
  warning,
});

const sanitizeEdge = (edge: any) => ({
  id: edge._id.toString(),
  from: edge.fromEntityId.toString(),
  to: edge.toEntityId.toString(),
  relationship: edge.relationship,
  confidence: edge.confidence,
  firstSeenAt: edge.firstSeenAt,
  evidenceCount: Array.isArray(edge.evidenceIds) ? edge.evidenceIds.length : 0,
});

export const getGraph = async (req: Request, res: Response): Promise<void> => {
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

  const focusParam = typeof req.query.focus === "string" ? req.query.focus : undefined;
  let focusEntity: any;
  if (focusParam) {
    if (!mongoose.isValidObjectId(focusParam)) {
      res.status(404).json({ message: "Not found" });
      return;
    }
    focusEntity = await Entity.findOne({ _id: focusParam, investigationId: investigation._id });
    if (!focusEntity) {
      res.status(404).json({ message: "Not found" });
      return;
    }
  } else {
    const seedNormalized = normalizeValue(investigation.inputType, investigation.inputValue);
    focusEntity = await Entity.findOne({
      investigationId: investigation._id,
      type: investigation.inputType,
      normalizedValue: seedNormalized,
    });
    if (!focusEntity) {
      res.status(404).json({ message: "Not found" });
      return;
    }
  }

  const focusId = focusEntity._id.toString();
  const neighborEdges = await Edge.find({
    investigationId: investigation._id,
    $or: [{ fromEntityId: focusEntity._id }, { toEntityId: focusEntity._id }],
  });

  const neighborIds = new Set<string>();
  for (const edge of neighborEdges) {
    const from = edge.fromEntityId.toString();
    const to = edge.toEntityId.toString();
    const other = from === focusId ? to : from;
    if (other !== focusId) neighborIds.add(other);
  }

  const neighborObjectIds = [...neighborIds].map(toObjectId);
  const neighborCandidates = neighborObjectIds.length
    ? await Entity.find({ _id: { $in: neighborObjectIds }, investigationId: investigation._id })
        .sort({ confidence: -1 })
        .limit(201)
    : [];

  const truncated = neighborCandidates.length > 200;
  const selectedNeighbors = truncated ? neighborCandidates.slice(0, 200) : neighborCandidates;
  const returnedNodes = [focusEntity, ...selectedNeighbors.filter((n) => n._id.toString() !== focusId)];

  const returnedIds = returnedNodes.map((n) => n._id);
  const returnedIdStrings = new Set(returnedIds.map((i) => i.toString()));

  const edgesBetween = await Edge.find({
    investigationId: investigation._id,
    fromEntityId: { $in: returnedIds },
    toEntityId: { $in: returnedIds },
  });

  const degreeAgg = await Edge.aggregate([
    {
      $match: {
        investigationId: investigation._id,
        $or: [{ fromEntityId: { $in: returnedIds } }, { toEntityId: { $in: returnedIds } }],
      },
    },
    { $project: { endpoints: ["$fromEntityId", "$toEntityId"] } },
    { $unwind: "$endpoints" },
    { $match: { endpoints: { $in: returnedIds } } },
    { $group: { _id: "$endpoints", degree: { $sum: 1 } } },
  ]);
  const degreeMap = new Map<string, number>(degreeAgg.map((d: any) => [d._id.toString(), d.degree]));

  const breachFindings = await Finding.find(
    { investigationId: investigation._id, entityId: { $in: returnedIds }, category: "breach" },
    { entityId: 1 }
  );
  const breachSet = new Set<string>(breachFindings.map((f: any) => f.entityId.toString()));

  const nodes = returnedNodes.map((node) => {
    const nid = node._id.toString();
    const warning = node.type === "breach" || breachSet.has(nid);
    return sanitizeNode(node, degreeMap.get(nid) ?? 0, warning);
  });

  const edges = edgesBetween
    .filter((e) => returnedIdStrings.has(e.fromEntityId.toString()) && returnedIdStrings.has(e.toEntityId.toString()))
    .map(sanitizeEdge);

  res.status(200).json({ seedId: focusId, truncated, nodes, edges });
};

export const getEntity = async (req: Request, res: Response): Promise<void> => {
  const { id, entityId } = req.params;
  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(entityId)) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const investigation = await Investigation.findOne({ _id: id, ownerId: req.user!.id });
  if (!investigation) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const entity = await Entity.findOne({ _id: entityId, investigationId: investigation._id });
  if (!entity) {
    res.status(404).json({ message: "Not found" });
    return;
  }

  const findings = await Finding.find({ investigationId: investigation._id, entityId: entity._id })
    .sort({ discoveredAt: -1 });

  const connectionEdges = await Edge.find({
    investigationId: investigation._id,
    $or: [{ fromEntityId: entity._id }, { toEntityId: entity._id }],
  })
    .sort({ firstSeenAt: -1 })
    .limit(100);

  const otherIds = new Set<string>();
  const evidenceIds = new Set<string>();
  for (const edge of connectionEdges) {
    const from = edge.fromEntityId.toString();
    const to = edge.toEntityId.toString();
    const other = from === entityId ? to : from;
    otherIds.add(other);
    for (const eid of (edge.evidenceIds || []).slice(0, 10)) {
      evidenceIds.add(eid.toString());
    }
  }

  const [otherEntities, evidenceDocs] = await Promise.all([
    otherIds.size
      ? Entity.find({ _id: { $in: [...otherIds].map(toObjectId) }, investigationId: investigation._id })
      : Promise.resolve([]),
    evidenceIds.size
      ? Finding.find({ _id: { $in: [...evidenceIds].map(toObjectId) }, investigationId: investigation._id })
      : Promise.resolve([]),
  ]);

  const otherMap = new Map(otherEntities.map((e: any) => [e._id.toString(), e]));
  const evidenceMap = new Map(evidenceDocs.map((f: any) => [f._id.toString(), f]));

  const connections = connectionEdges.map((edge: any) => {
    const from = edge.fromEntityId.toString();
    const direction = from === entityId ? "outgoing" : "incoming";
    const otherId = direction === "outgoing" ? edge.toEntityId.toString() : from;
    const other = otherMap.get(otherId);
    const evidence = (edge.evidenceIds || [])
      .slice(0, 10)
      .map((eid: any) => evidenceMap.get(eid.toString()))
      .filter(Boolean)
      .map((f: any) => ({
        id: f._id.toString(),
        title: f.title,
        source: f.source,
        sourceUrl: f.sourceUrl,
        confidence: f.confidence,
      }));

    return {
      edgeId: edge._id.toString(),
      relationship: edge.relationship,
      confidence: edge.confidence,
      direction,
      other: other
        ? { id: other._id.toString(), type: other.type, value: other.value }
        : { id: otherId, type: "unknown", value: "" },
      evidence,
    };
  });

  res.status(200).json({
    entity: {
      id: entity._id.toString(),
      type: entity.type,
      value: entity.value,
      confidence: entity.confidence,
      firstSeenAt: entity.firstSeenAt,
      lastSeenAt: entity.lastSeenAt,
    },
    findings: findings.map((f: any) => ({
      id: f._id.toString(),
      category: f.category,
      severity: f.severity,
      title: f.title,
      source: f.source,
      sourceUrl: f.sourceUrl,
      confidence: f.confidence,
      discoveredAt: f.discoveredAt,
    })),
    connections,
  });
};
