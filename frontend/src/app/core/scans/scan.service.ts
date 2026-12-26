import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, concat, map, of, switchMap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { isObjectId, serverMessage, truncate } from '../text.utils';
import {
  ALREADY_RUNNING_MESSAGE,
  NOT_FOUND_MESSAGE,
  POLL_ERROR_MESSAGE,
  STILL_RUNNING_MESSAGE,
  Scan,
  ScanState,
  StartScanResponse,
} from './scan.models';
import { POLL_SCHEDULER, pollUntil } from './scan.poller';

// real SpiderFoot scans take minutes: 3 s x 200 polls = 10 min, the server-side SpiderFoot timeout
export const SCAN_POLL_INTERVAL_MS = 3000;
export const SCAN_MAX_POLLS = 200;
export const SCAN_MAX_CONSECUTIVE_ERRORS = 3;

export type StartErrorResult = { resumeScanId: string } | { status: number; message: string };

/** Maps an error from POST /investigations/:id/scan to "resume this scan" or a message to show. */
export const classifyStartError = (err: unknown): StartErrorResult => {
  const status = err instanceof HttpErrorResponse ? err.status : 0;
  const body = err instanceof HttpErrorResponse && err.error && typeof err.error === 'object' ? (err.error as Record<string, unknown>) : {};
  if (status === 409 && body['message'] === 'Scan already running') {
    const scanId = body['scanId'];
    if (isObjectId(scanId)) return { resumeScanId: scanId };
    return { status, message: ALREADY_RUNNING_MESSAGE };
  }
  if (status === 404) return { status, message: NOT_FOUND_MESSAGE };
  return { status, message: serverMessage(err) };
};

/** "Scan failed", plus at most 120 characters of the server error when it is a string. */
export const scanFailedMessage = (error: unknown): string => {
  const detail = typeof error === 'string' ? error.trim() : '';
  if (!detail || detail === 'Scan failed') return 'Scan failed';
  return `Scan failed: ${truncate(detail, 120)}`;
};

export const isScanFinished = (scan: Scan | null | undefined): boolean =>
  !!scan && (scan.status === 'completed' || scan.status === 'failed');

@Injectable({ providedIn: 'root' })
export class ScanService {
  private readonly http = inject(HttpClient);
  private readonly scheduler = inject(POLL_SCHEDULER);
  private readonly apiUrl = environment.apiUrl;

  startScan(investigationId: string): Observable<StartScanResponse> {
    if (!isObjectId(investigationId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    return this.http.post<StartScanResponse>(`${this.apiUrl}/investigations/${investigationId}/scan`, {}, { withCredentials: true });
  }

  getScan(scanId: string): Observable<Scan> {
    if (!isObjectId(scanId)) {
      return throwError(() => new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
    }
    return this.http.get<Scan>(`${this.apiUrl}/scans/${scanId}`, { withCredentials: true });
  }

  /** Starts a scan (or resumes the running one on 409) and polls it until it ends. Unsubscribe stops everything. */
  runAndWatch(investigationId: string): Observable<ScanState> {
    const start$ = this.startScan(investigationId).pipe(
      map((res): StartErrorResult => (isObjectId(res?.scanId) ? { resumeScanId: res.scanId } : { status: 0, message: 'Something went wrong' })),
      catchError((err: unknown) => of(classifyStartError(err)))
    );
    return concat(
      of<ScanState>({ phase: 'starting' }),
      start$.pipe(
        switchMap((result) =>
          'resumeScanId' in result
            ? this.watch(result.resumeScanId)
            : of<ScanState>({ phase: 'error', status: result.status, message: result.message })
        )
      )
    );
  }

  /** Polls one scan id. */
  watch(scanId: string): Observable<ScanState> {
    const poll$ = pollUntil(() => this.getScan(scanId), isScanFinished, {
      intervalMs: SCAN_POLL_INTERVAL_MS,
      maxPolls: SCAN_MAX_POLLS,
      maxConsecutiveErrors: SCAN_MAX_CONSECUTIVE_ERRORS,
      scheduler: this.scheduler,
    }).pipe(
      map((ev): ScanState => {
        switch (ev.type) {
          case 'value':
            return { phase: 'running', scanId };
          case 'done':
            return ev.value.status === 'completed'
              ? { phase: 'completed', scanId }
              : { phase: 'failed', scanId, message: scanFailedMessage(ev.value.error) };
          case 'max-polls':
            return { phase: 'timeout', scanId, message: STILL_RUNNING_MESSAGE };
          default:
            return { phase: 'poll-error', scanId, message: POLL_ERROR_MESSAGE };
        }
      })
    );
    return concat(of<ScanState>({ phase: 'running', scanId }), poll$);
  }
}
