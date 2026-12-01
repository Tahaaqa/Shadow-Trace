import { z } from "zod";

export const roleSchema = z.object({
  role: z.enum(["viewer", "investigator", "analyst", "admin"]),
});

export const parseActionFilter = (query: Record<string, unknown>): string | undefined => {
  const action = query.action;
  return typeof action === "string" && action.trim() ? action.trim() : undefined;
};
