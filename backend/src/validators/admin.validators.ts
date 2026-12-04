import { z } from "zod";

export const roleSchema = z.object({
  role: z.enum(["viewer", "investigator", "analyst", "admin"]),
});

export const ADMIN_MAX_LIMIT = 100;
export const USERS_DEFAULT_LIMIT = 100;
export const AUDIT_DEFAULT_LIMIT = 50;
const MAX_PAGE = 100000;

// Query values must be plain strings; arrays/objects such as ?page[$gt]=1 or ?action[$ne]=x fail.
const positiveIntString = z
  .string()
  .regex(/^[1-9][0-9]{0,8}$/)
  .transform((v) => Number(v));

const adminListQuerySchema = z.object({
  page: positiveIntString.refine((n) => n <= MAX_PAGE).optional(),
  limit: positiveIntString.optional(),
  action: z.string().max(64).regex(/^[A-Z_]+$/).optional(),
});

export interface AdminListQuery {
  page: number;
  limit: number;
  skip: number;
  action?: string;
}

/** Validates page/limit (positive integers, limit capped at 100) and, if allowed, action. Null means 400. */
export const parseAdminListQuery = (
  query: unknown,
  opts: { defaultLimit: number; allowAction: boolean }
): AdminListQuery | null => {
  const raw = query && typeof query === "object" ? (query as Record<string, unknown>) : {};
  const picked = {
    page: raw.page,
    limit: raw.limit,
    action: opts.allowAction ? raw.action : undefined,
  };
  const parsed = adminListQuerySchema.safeParse(picked);
  if (!parsed.success) return null;
  const page = parsed.data.page ?? 1;
  const limit = Math.min(parsed.data.limit ?? opts.defaultLimit, ADMIN_MAX_LIMIT);
  return { page, limit, skip: (page - 1) * limit, action: parsed.data.action };
};
