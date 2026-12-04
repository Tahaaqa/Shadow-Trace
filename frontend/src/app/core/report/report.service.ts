import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { isObjectId } from '../text.utils';
import { InvestigationReport } from './report.models';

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
}
