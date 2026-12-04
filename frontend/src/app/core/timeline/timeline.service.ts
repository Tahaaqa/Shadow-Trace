import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { isObjectId } from '../text.utils';
import { TimelineOrder, TimelineResponse } from './timeline.models';

@Injectable({ providedIn: 'root' })
export class TimelineService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  list(investigationId: string, opts: { page: number; limit: number; order: TimelineOrder }): Observable<TimelineResponse> {
    if (!isObjectId(investigationId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    const params = new HttpParams()
      .set('page', Math.max(1, Math.floor(opts.page)))
      .set('limit', Math.min(100, Math.max(1, Math.floor(opts.limit))))
      .set('order', opts.order === 'asc' ? 'asc' : 'desc');
    return this.http.get<TimelineResponse>(`${this.apiUrl}/investigations/${investigationId}/timeline`, {
      params,
      withCredentials: true,
    });
  }
}
