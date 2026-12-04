import { truncate } from '../text.utils';

/**
 * Every audit action name the backend writes (writeAuditLog calls in backend/src).
 * MUST be kept in sync with the backend: add a name here when the backend adds one.
 */
export const AUDIT_ACTIONS = [
  'LOGIN_SUCCESS',
  'LOGIN_FAILURE',
  'TOKEN_REFRESH',
  'REFRESH_REUSE_DETECTED',
  'LOGOUT',
  'ROLE_CHANGED',
  'INVESTIGATION_CREATED',
  'INVESTIGATION_DELETED',
  'SCAN_STARTED',
  'SCAN_COMPLETED',
  'SCAN_FAILED',
  'REPORT_EXPORTED',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const META_MAX_KEYS = 6;
export const META_MAX_CHARS = 80;

export interface MetaEntry {
  key: string;
  value: string;
}

/**
 * Whitelist formatter for audit "meta": at most 6 keys, only string, number or boolean values
 * (nested objects, arrays, null and the rest are skipped), keys and values truncated to 80
 * characters. Returns plain text pairs for interpolation: never JSON, never HTML. Never throws.
 */
export const formatMeta = (meta: unknown): MetaEntry[] => {
  try {
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return [];
    const out: MetaEntry[] = [];
    for (const key of Object.keys(meta)) {
      if (out.length >= META_MAX_KEYS) break;
      const v = (meta as Record<string, unknown>)[key];
      let value: string | null = null;
      if (typeof v === 'string') value = truncate(v, META_MAX_CHARS);
      else if (typeof v === 'number' && Number.isFinite(v)) value = truncate(String(v), META_MAX_CHARS);
      else if (typeof v === 'boolean') value = v ? 'true' : 'false';
      if (value === null) continue;
      out.push({ key: truncate(key, META_MAX_CHARS), value });
    }
    return out;
  } catch {
    return [];
  }
};

/** First 6 and last 4 characters of an id, or "n/a". */
export const shortId = (id: unknown): string => {
  if (typeof id !== 'string' || !id) return 'n/a';
  return id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
};
