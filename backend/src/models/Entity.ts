import mongoose, { Schema } from "mongoose";

const entitySchema = new Schema(
  {
    investigationId: { type: Schema.Types.ObjectId, required: true, ref: "Investigation" },
    type: { type: String, required: true },
    value: { type: String, required: true },
    normalizedValue: { type: String, required: true },
    confidence: { type: Number, required: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    metadata: { type: Schema.Types.Mixed, required: true },
  },
  { versionKey: false }
);

entitySchema.index(
  { investigationId: 1, type: 1, normalizedValue: 1 },
  { unique: true }
);

export const Entity = mongoose.model("Entity", entitySchema);
