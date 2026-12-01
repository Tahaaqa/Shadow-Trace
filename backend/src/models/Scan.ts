import mongoose, { Schema } from "mongoose";

const scanSchema = new Schema(
  {
    investigationId: { type: Schema.Types.ObjectId, required: true, ref: "Investigation" },
    provider: { type: String, required: true },
    externalScanId: { type: String, required: true },
    status: { type: String, required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    error: { type: Schema.Types.Mixed, default: null },
  },
  { versionKey: false }
);

export const Scan = mongoose.model("Scan", scanSchema);
