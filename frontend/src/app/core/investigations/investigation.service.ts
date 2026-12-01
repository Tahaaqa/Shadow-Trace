import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  CreateInvestigationRequest,
  Investigation,
  InvestigationListResponse,
} from './investigation.models';

@Injectable({ providedIn: 'root' })
export class InvestigationService {
  private readonly apiUrl = environment.apiUrl;

  constructor(private readonly http: HttpClient) {}

  list(page: number, limit: number): Observable<InvestigationListResponse> {
    const params = new HttpParams().set('page', page).set('limit', limit);
    return this.http.get<InvestigationListResponse>(`${this.apiUrl}/investigations`, {
      params,
      withCredentials: true,
    });
  }

  create(payload: CreateInvestigationRequest): Observable<Investigation> {
    return this.http.post<Investigation>(`${this.apiUrl}/investigations`, payload, {
      withCredentials: true,
    });
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/investigations/${id}`, {
      withCredentials: true,
    });
  }
}
