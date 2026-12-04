import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { isObjectId } from '../text.utils';
import { AdminUser, AuditLogItem, Page, SourcesResponse, UserRole } from './admin.models';
import { AUDIT_ACTIONS } from './audit.utils';

export const ADMIN_PAGE_LIMIT = 20;

@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${environment.apiUrl}/admin`;

  listUsers(page: number): Observable<Page<AdminUser>> {
    const params = new HttpParams().set('page', Math.max(1, Math.floor(page))).set('limit', ADMIN_PAGE_LIMIT);
    return this.http.get<Page<AdminUser>>(`${this.apiUrl}/users`, { params, withCredentials: true });
  }

  changeRole(userId: string, role: UserRole): Observable<{ id: string; email: string; role: string }> {
    if (!isObjectId(userId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    return this.http.patch<{ id: string; email: string; role: string }>(`${this.apiUrl}/users/${userId}/role`, { role }, { withCredentials: true });
  }

  listAuditLogs(page: number, action: string | null): Observable<Page<AuditLogItem>> {
    let params = new HttpParams().set('page', Math.max(1, Math.floor(page))).set('limit', ADMIN_PAGE_LIMIT);
    if (action && (AUDIT_ACTIONS as readonly string[]).includes(action)) params = params.set('action', action);
    return this.http.get<Page<AuditLogItem>>(`${this.apiUrl}/audit-logs`, { params, withCredentials: true });
  }

  getSources(): Observable<SourcesResponse> {
    return this.http.get<SourcesResponse>(`${this.apiUrl}/sources`, { withCredentials: true });
  }
}
