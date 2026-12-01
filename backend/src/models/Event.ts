import mongoose, { Schema } from "mongoose";

const eventSchema = new Schema(
  {
    investigationId: { type: Schema.Types.ObjectId, required: true, ref: "Investigation" },
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    createdAt: { type: Date, required: true },
  },
  { versionKey: false }
);

eventSchema.index({ investigationId: 1, createdAt: 1 });

export const Event = mongoose.model("Event", eventSchema);
