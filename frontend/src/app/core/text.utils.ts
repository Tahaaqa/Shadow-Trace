import { HttpErrorResponse } from '@angular/common/http';

/** Truncates a value to max characters; non-strings become ''. Never throws. */
export const truncate = (value: unknown, max: number): string => {
  if (typeof value !== 'string') return '';
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
};

/** True only for a 24-character hexadecimal MongoDB id. */
export const isObjectId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);

/** Finite number or null (never NaN / Infinity). */
export const finiteOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Formats a number with fixed decimals, or "n/a" for anything that is not a finite number. */
export const formatNumber = (value: unknown, decimals = 0): string => {
  const n = finiteOrNull(value);
  return n === null ? 'n/a' : n.toFixed(decimals);
};

/** The server "message" when it is a non-empty string (max 120 chars), otherwise "Something went wrong". */
export const serverMessage = (err: unknown): string => {
  const body = err instanceof HttpErrorResponse ? err.error : undefined;
  const msg = body && typeof body === 'object' ? (body as Record<string, unknown>)['message'] : undefined;
  return typeof msg === 'string' && msg.trim() ? truncate(msg.trim(), 120) : 'Something went wrong';
};
