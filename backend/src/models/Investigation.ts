import mongoose, { Schema } from "mongoose";

const investigationSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    label: { type: String, required: true },
    inputType: { type: String, required: true },
    inputValue: { type: String, required: true },
    status: { type: String, required: true },
    createdAt: { type: Date, required: true },
    completedAt: { type: Date, required: true },
  },
  { versionKey: false }
);

export const Investigation = mongoose.model("Investigation", investigationSchema);
