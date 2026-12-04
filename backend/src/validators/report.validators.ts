import { z } from "zod";

/** Body of POST /api/investigations/:id/report/export. Only "print" is supported for now. */
export const reportExportSchema = z
  .object({
    format: z.literal("print"),
  })
  .strict();
