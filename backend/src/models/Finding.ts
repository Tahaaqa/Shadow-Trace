import mongoose, { Schema } from "mongoose";

const findingSchema = new Schema(
  {
    investigationId: { type: Schema.Types.ObjectId, required: true, ref: "Investigation" },
    entityId: { type: Schema.Types.ObjectId, required: true, ref: "Entity" },
    category: { type: String, required: true },
    severity: { type: String, required: true },
    title: { type: String, required: true },
    source: { type: String, required: true },
    sourceUrl: { type: String, required: true },
    confidence: { type: Number, required: true },
    discoveredAt: { type: Date, required: true },
    rawReference: { type: String, required: true },
  },
  { versionKey: false }
);

findingSchema.index({ investigationId: 1, category: 1, discoveredAt: -1 });

export const Finding = mongoose.model("Finding", findingSchema);
