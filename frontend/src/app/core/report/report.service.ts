import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, map, throwError, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';
import { isObjectId } from '../text.utils';
import { InvestigationReport } from './report.models';

export const EXPORT_TIMEOUT_MS = 3000;

@Injectable({ providedIn: 'root' })
export class ReportService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  getReport(investigationId: string): Observable<InvestigationReport> {
    if (!isObjectId(investigationId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    return this.http.get<InvestigationReport>(`${this.apiUrl}/investigations/${investigationId}/report`, {
      withCredentials: true,
    });
  }

  /** Records a print export in the audit log (204, no body). Fails after 3 seconds. */
  recordExport(investigationId: string): Observable<void> {
    if (!isObjectId(investigationId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    return this.http
      .post<void>(`${this.apiUrl}/investigations/${investigationId}/report/export`, { format: 'print' }, { withCredentials: true })
      .pipe(
        timeout(EXPORT_TIMEOUT_MS),
        map(() => undefined)
      );
  }
}
