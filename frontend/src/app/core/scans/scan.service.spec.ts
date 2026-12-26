import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { VirtualTimeScheduler } from 'rxjs';
import { environment } from '../../../environments/environment';
import { ScanState } from './scan.models';
import { POLL_SCHEDULER } from './scan.poller';
import { SCAN_POLL_INTERVAL_MS, ScanService, scanFailedMessage } from './scan.service';

describe('ScanService.runAndWatch', () => {
  const INV = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const SCAN = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  let service: ScanService;
  let http: HttpTestingController;
  let vts: VirtualTimeScheduler;
  const advance = (ms: number) => {
    const target = vts.frame + ms;
    vts.maxFrames = target;
    vts.flush();
    vts.frame = target; // the clock moves even when nothing ran
  };
  const scanBody = (status: string, error: string | null = null) => ({
    id: SCAN, investigationId: INV, status, startedAt: '2026-01-01T00:00:00Z', finishedAt: null, error,
  });

  beforeEach(() => {
    vts = new VirtualTimeScheduler();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting(), { provide: POLL_SCHEDULER, useValue: vts }],
    });
    service = TestBed.inject(ScanService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('starts a scan and polls until completed', () => {
    const states: ScanState[] = [];
    service.runAndWatch(INV).subscribe((s) => states.push(s));
    http.expectOne({ method: 'POST', url: `${environment.apiUrl}/investigations/${INV}/scan` }).flush({ scanId: SCAN, status: 'running' }, { status: 202, statusText: 'Accepted' });
    advance(SCAN_POLL_INTERVAL_MS);
    http.expectOne(`${environment.apiUrl}/scans/${SCAN}`).flush(scanBody('running'));
    advance(SCAN_POLL_INTERVAL_MS);
    http.expectOne(`${environment.apiUrl}/scans/${SCAN}`).flush(scanBody('completed'));
    expect(states.map((s) => s.phase)).toEqual(['starting', 'running', 'running', 'completed']);
  });

  it('resumes polling the scanId from a 409 "Scan already running"', () => {
    const states: ScanState[] = [];
    service.runAndWatch(INV).subscribe((s) => states.push(s));
    http.expectOne(`${environment.apiUrl}/investigations/${INV}/scan`).flush({ message: 'Scan already running', scanId: SCAN }, { status: 409, statusText: 'Conflict' });
    expect(states[states.length - 1]).toEqual({ phase: 'running', scanId: SCAN });
    advance(SCAN_POLL_INTERVAL_MS);
    http.expectOne(`${environment.apiUrl}/scans/${SCAN}`).flush(scanBody('failed', 'Scan timed out'));
    expect(states[states.length - 1]).toEqual({ phase: 'failed', scanId: SCAN, message: 'Scan failed: Scan timed out' });
  });

  it('409 without scanId shows "A scan is already running" and does not poll', () => {
    const states: ScanState[] = [];
    service.runAndWatch(INV).subscribe((s) => states.push(s));
    http.expectOne(`${environment.apiUrl}/investigations/${INV}/scan`).flush({ message: 'Scan already running' }, { status: 409, statusText: 'Conflict' });
    advance(100000);
    http.expectNone(`${environment.apiUrl}/scans/${SCAN}`);
    expect(states[states.length - 1]).toEqual({ phase: 'error', status: 409, message: 'A scan is already running' });
  });

  it('other 409 shows the server message truncated to 120', () => {
    const states: ScanState[] = [];
    service.runAndWatch(INV).subscribe((s) => states.push(s));
    http.expectOne(`${environment.apiUrl}/investigations/${INV}/scan`).flush({ message: 'x'.repeat(300) }, { status: 409, statusText: 'Conflict' });
    const last = states[states.length - 1] as { message: string };
    expect(last.message.length).toBe(120);
  });

  it('429 shows the server message; 404 shows Investigation not found; odd bodies give a generic message', () => {
    const run = (status: number, body: unknown) => {
      const states: ScanState[] = [];
      service.runAndWatch(INV).subscribe((s) => states.push(s));
      http.expectOne(`${environment.apiUrl}/investigations/${INV}/scan`).flush(body as any, { status, statusText: 'x' });
      return states[states.length - 1] as { message: string };
    };
    expect(run(429, { message: 'Scan daily limit exceeded' }).message).toBe('Scan daily limit exceeded');
    expect(run(404, { message: 'Not found' }).message).toBe('Investigation not found');
    expect(run(500, '<html>oops</html>').message).toBe('Something went wrong');
    expect(run(409, { message: 42 }).message).toBe('Something went wrong');
  });

  it('never renders the raw scan error: "Scan failed" plus at most 120 chars', () => {
    expect(scanFailedMessage(null)).toBe('Scan failed');
    expect(scanFailedMessage({ stack: 'x' })).toBe('Scan failed');
    expect(scanFailedMessage('Scan failed')).toBe('Scan failed');
    expect(scanFailedMessage('y'.repeat(500)).length).toBe('Scan failed: '.length + 120);
  });

  it('unsubscribing stops polling and cancels the request', () => {
    const sub = service.runAndWatch(INV).subscribe();
    http.expectOne(`${environment.apiUrl}/investigations/${INV}/scan`).flush({ scanId: SCAN, status: 'running' });
    advance(SCAN_POLL_INTERVAL_MS);
    const req = http.expectOne(`${environment.apiUrl}/scans/${SCAN}`);
    sub.unsubscribe();
    expect(req.cancelled).toBeTrue();
    expect(vts.actions.length).toBe(0);
  });
});
