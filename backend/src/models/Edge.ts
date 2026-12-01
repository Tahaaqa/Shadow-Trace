import mongoose, { Schema } from "mongoose";

const edgeSchema = new Schema(
  {
    investigationId: { type: Schema.Types.ObjectId, required: true, ref: "Investigation" },
    fromEntityId: { type: Schema.Types.ObjectId, required: true, ref: "Entity" },
    toEntityId: { type: Schema.Types.ObjectId, required: true, ref: "Entity" },
    relationship: { type: String, required: true },
    confidence: { type: Number, required: true },
    evidenceIds: { type: [Schema.Types.ObjectId], required: true },
    firstSeenAt: { type: Date, required: true },
  },
  { versionKey: false }
);

edgeSchema.index(
  { investigationId: 1, fromEntityId: 1, toEntityId: 1, relationship: 1 },
  { unique: true }
);

export const Edge = mongoose.model("Edge", edgeSchema);
