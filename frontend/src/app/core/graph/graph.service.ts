import { HttpClient, HttpParams } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import { environment } from "../../../environments/environment";
import { EntityDetail, GraphResponse } from "./graph.model";

@Injectable({ providedIn: "root" })
export class GraphService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl;

  getGraph(investigationId: string, focus?: string) {
    let params = new HttpParams();
    if (focus) params = params.set("focus", focus);
    return this.http.get<GraphResponse>(`${this.apiUrl}/investigations/${investigationId}/graph`, { params });
  }

  getEntity(investigationId: string, entityId: string) {
    return this.http.get<EntityDetail>(`${this.apiUrl}/investigations/${investigationId}/entities/${entityId}`);
  }
}
