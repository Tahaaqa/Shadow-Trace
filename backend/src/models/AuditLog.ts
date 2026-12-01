import mongoose, { Schema } from "mongoose";

const auditLogSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: false, ref: "User" },
    action: { type: String, required: true },
    ip: { type: String, required: true },
    userAgent: { type: String, required: true },
    meta: { type: Schema.Types.Mixed, required: false },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false }
);

export const AuditLog = mongoose.model("AuditLog", auditLogSchema);
