import mongoose, { Schema } from "mongoose";

const sessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    currentJti: { type: String, required: true },
    usedJtis: { type: [String], required: true, default: [] },
    revoked: { type: Boolean, required: true, default: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false }
);

export const Session = mongoose.model("Session", sessionSchema);
