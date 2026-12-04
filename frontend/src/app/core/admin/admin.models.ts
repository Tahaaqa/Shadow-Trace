export type UserRole = 'viewer' | 'investigator' | 'analyst' | 'admin';
export const USER_ROLES: readonly UserRole[] = ['viewer', 'investigator', 'analyst', 'admin'];

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
}

/** GET /api/admin/users item */
export interface AdminUser {
  id: string;
  email: string;
  role: UserRole | string;
  createdAt: string | null;
  lastLoginAt: string | null;
}

/** GET /api/admin/audit-logs item (explicit DTO from the API) */
export interface AuditLogItem {
  id: string;
  action: string;
  userId: string | null;
  ip: string;
  userAgent: string;
  meta: unknown;
  createdAt: string | null;
}

/** GET /api/admin/sources */
export interface SourceStatus {
  name: string;
  configured: boolean;
}

export interface SourcesResponse {
  sources: SourceStatus[];
}
