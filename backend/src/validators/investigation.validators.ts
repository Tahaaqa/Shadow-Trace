import net from "net";
import { z } from "zod";
import { DENYLIST_MESSAGE, isDeniedDomain } from "../config/denylist";

export const CONSENT_MESSAGE =
  "You must confirm you own or are authorized to assess this target";

const isValidHostname = (value: string): boolean => {
  if (value.length > 253) return false;
  const labels = value.split(".");
  if (labels.length < 2) return false;
  if (labels.some((l) => l.length < 1 || l.length > 63)) return false;
  if (!labels.every((l) => /^[A-Za-z0-9-]+$/.test(l))) return false;
  if (labels.some((l) => l.startsWith("-") || l.endsWith("-"))) return false;
  const last = labels[labels.length - 1];
  return /[A-Za-z]/.test(last);
};

export const createInvestigationSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    inputType: z.enum(["email", "username", "domain"]),
    inputValue: z.string().trim().min(1),
    consent: z.literal(true, {
      errorMap: () => ({ message: CONSENT_MESSAGE }),
    }),
  })
  .superRefine((data, ctx) => {
    if (data.inputType === "email") {
      const value = data.inputValue.toLowerCase();
      const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
      if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["inputValue"], message: "Invalid email" });
      return;
    }

    if (data.inputType === "username") {
      if (!/^[A-Za-z0-9._-]{3,64}$/.test(data.inputValue)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["inputValue"],
          message: "Username must be 3-64 chars: letters, digits, dot, underscore, hyphen",
        });
      }
      return;
    }

    const domain = data.inputValue.toLowerCase().replace(/\.$/, "");
    if (net.isIP(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["inputValue"], message: DENYLIST_MESSAGE });
      return;
    }
    if (!isValidHostname(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["inputValue"], message: "Invalid domain" });
      return;
    }
    if (isDeniedDomain(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["inputValue"], message: DENYLIST_MESSAGE });
    }
  });

export type CreateInvestigationInput = z.infer<typeof createInvestigationSchema>;

export const parsePagination = (query: Record<string, unknown>, maxLimit: number) => {
  const pageRaw = Number(query.page);
  const limitRaw = Number(query.limit);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), maxLimit) : maxLimit;
  return { page, limit, skip: (page - 1) * limit };
};
