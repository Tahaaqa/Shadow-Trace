import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject, VirtualTimeScheduler, finalize, of } from 'rxjs';
import { InvestigationPage, LIST_REFRESH_INTERVAL_MS, LIST_REFRESH_MAX_POLLS, SCORE_CONCURRENCY, formatElapsed } from './investigation.page';
import { ReportService } from '../../core/report/report.service';
import { InvestigationService } from '../../core/investigations/investigation.service';
import { Investigation, InvestigationListResponse } from '../../core/investigations/investigation.models';
import { ScanService } from '../../core/scans/scan.service';
import { ScanState } from '../../core/scans/scan.models';
import { POLL_SCHEDULER } from '../../core/scans/scan.poller';
import { environment } from '../../../environments/environment';

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const inv = (status: string): Investigation => ({
  _id: ID, ownerId: 'o', label: 'Demo', inputType: 'email', inputValue: 'a@example.com', status,
  createdAt: '2026-01-01T00:00:00Z', completedAt: null,
});
const listOf = (status: string): InvestigationListResponse => ({ items: [inv(status)], page: 1, limit: 10, total: 1 });

describe('InvestigationPage (dashboard scan control)', () => {
  let vts: VirtualTimeScheduler;
  let listSpy: jasmine.Spy;
  let listStatus: string;
  let reportSpy: jasmine.Spy;
  const advance = (ms: number) => {
    const target = vts.frame + ms;
    vts.maxFrames = target;
    vts.flush();
    vts.frame = target;
  };

  const setup = (scanService?: Partial<ScanService>) => {
    vts = new VirtualTimeScheduler();
    listSpy = jasmine.createSpy('list').and.callFake(() => of(listOf(listStatus)));
    reportSpy = jasmine.createSpy('getReport').and.callFake(() => of({ score: { value: 62, band: 'High' } }));
    const providers: any[] = [
      provideRouter([]),
      provideHttpClient(withXhr()),
      provideHttpClientTesting(),
      { provide: InvestigationService, useValue: { list: listSpy, create: () => of({}), delete: () => of(void 0) } },
      { provide: POLL_SCHEDULER, useValue: vts },
      { provide: ReportService, useValue: { getReport: reportSpy } },
    ];
    if (scanService) providers.push({ provide: ScanService, useValue: scanService });
    TestBed.configureTestingModule({ imports: [InvestigationPage], providers });
    const fixture: ComponentFixture<InvestigationPage> = TestBed.createComponent(InvestigationPage);
    fixture.detectChanges();
    return fixture;
  };
  const runButton = (f: ComponentFixture<InvestigationPage>): HTMLButtonElement =>
    f.nativeElement.querySelector(`[data-testid="run-${ID}"]`);
  const badgeText = (f: ComponentFixture<InvestigationPage>): string =>
    (f.nativeElement.querySelector(`[data-testid="status-${ID}"] .badge-text`) as HTMLElement).textContent!.trim();

  it('Run scan is disabled while a scan is running, and a second click never starts another scan', () => {
    listStatus = 'completed';
    const states = new Subject<ScanState>();
    const runAndWatch = jasmine.createSpy('runAndWatch').and.returnValue(states.asObservable());
    const fixture = setup({ runAndWatch });
    expect(runButton(fixture).disabled).toBeFalse();

    runButton(fixture).click();
    states.next({ phase: 'starting' });
    states.next({ phase: 'running', scanId: 'bbbbbbbbbbbbbbbbbbbbbbbb' });
    fixture.detectChanges();

    expect(runButton(fixture).disabled).toBeTrue();
    expect(badgeText(fixture)).toBe('running');
    const spinner = fixture.nativeElement.querySelector('.spinner') as HTMLElement;
    expect(spinner).not.toBeNull();
    expect(spinner.getAttribute('aria-label')).toBe('Scan in progress');

    runButton(fixture).click();
    fixture.componentInstance.runScan(inv('completed'));
    expect(runAndWatch).toHaveBeenCalledTimes(1);

    // the scan ends: list reloaded exactly once, button enabled again
    const listCallsBefore = listSpy.calls.count();
    states.next({ phase: 'completed', scanId: 'bbbbbbbbbbbbbbbbbbbbbbbb' });
    states.complete();
    fixture.detectChanges();
    expect(listSpy.calls.count()).toBe(listCallsBefore + 1);
    expect(badgeText(fixture)).toBe('completed');
    expect(runButton(fixture).disabled).toBeFalse();
  });

  it('a 429 shows the server message (real ScanService, mocked HTTP)', () => {
    listStatus = 'completed';
    const fixture = setup();
    const http = TestBed.inject(HttpTestingController);
    runButton(fixture).click();
    http.expectOne(`${environment.apiUrl}/investigations/${ID}/scan`).flush({ message: 'Scan daily limit exceeded' }, { status: 429, statusText: 'Too Many Requests' });
    fixture.detectChanges();
    const alert = fixture.nativeElement.querySelector('.row-msg[role="alert"]') as HTMLElement;
    expect(alert.textContent!.trim()).toBe('Scan daily limit exceeded');
    expect(runButton(fixture).disabled).toBeFalse();
    http.verify();
  });

  it('a row loaded as running keeps Run scan disabled and refreshes the list (bounded) until it is no longer running', () => {
    listStatus = 'running';
    const runAndWatch = jasmine.createSpy('runAndWatch');
    const fixture = setup({ runAndWatch });
    expect(runButton(fixture).disabled).toBeTrue();
    expect(badgeText(fixture)).toBe('running');
    expect(listSpy.calls.count()).toBe(1);

    advance(LIST_REFRESH_INTERVAL_MS);
    expect(listSpy.calls.count()).toBe(2);
    listStatus = 'completed';
    advance(LIST_REFRESH_INTERVAL_MS);
    expect(listSpy.calls.count()).toBe(3);
    fixture.detectChanges();
    expect(badgeText(fixture)).toBe('completed');
    advance(LIST_REFRESH_INTERVAL_MS * LIST_REFRESH_MAX_POLLS);
    expect(listSpy.calls.count()).toBe(3);
    expect(vts.actions.length).toBe(0);
    expect(runAndWatch).not.toHaveBeenCalled();
  });

  it('the list refresh stops after LIST_REFRESH_MAX_POLLS polls', () => {
    listStatus = 'running';
    setup({ runAndWatch: jasmine.createSpy('runAndWatch') });
    vts.maxFrames = Infinity;
    vts.flush();
    expect(listSpy.calls.count()).toBe(1 + LIST_REFRESH_MAX_POLLS);
    expect(vts.actions.length).toBe(0);
  });

  it('destroying the page stops every timer and the scan subscription', () => {
    listStatus = 'running';
    const states = new Subject<ScanState>();
    const fixture = setup({ runAndWatch: () => states.asObservable() });
    expect(vts.actions.length).toBe(1);
    fixture.destroy();
    expect(vts.actions.length).toBe(0);
    advance(LIST_REFRESH_INTERVAL_MS * (LIST_REFRESH_MAX_POLLS + 10));
    expect(listSpy.calls.count()).toBe(1);
    expect(states.observed).toBeFalse();
  });

  it('score chips load from the report API only for scanned rows, at most SCORE_CONCURRENCY at a time, and refetch only when the last scan changed', () => {
    listStatus = 'completed';
    const many = Array.from({ length: 6 }, (_, i) => ({ ...inv('completed'), _id: `${i}`.repeat(24), completedAt: '2026-01-02T00:00:00Z' }));
    const never = { ...inv('created'), _id: 'f'.repeat(24), completedAt: null };
    const pending: Array<Subject<unknown>> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    setup();
    listSpy.and.returnValue(of({ items: [...many, never], page: 1, limit: 10, total: 7 }));
    reportSpy.and.callFake(() => {
      const s = new Subject<unknown>();
      pending.push(s);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return s.pipe(finalize(() => inFlight--));
    });
    const fixture = TestBed.createComponent(InvestigationPage);
    fixture.detectChanges();
    expect(reportSpy.calls.count()).toBe(SCORE_CONCURRENCY);
    while (pending.length) {
      const s = pending.shift()!;
      s.next({ score: { value: 41.6, band: 'Moderate' } });
      s.complete();
    }
    fixture.detectChanges();
    expect(reportSpy.calls.count()).toBe(6);
    expect(maxInFlight).toBe(SCORE_CONCURRENCY);
    const chip = fixture.nativeElement.querySelector(`[data-testid="score-${'0'.repeat(24)}"]`) as HTMLElement;
    expect(chip.textContent!.replace(/\s+/g, ' ').trim()).toBe('◐ 42 · Moderate');
    expect(fixture.nativeElement.querySelector(`[data-testid="score-${'f'.repeat(24)}"]`)).toBeNull();

    fixture.componentInstance.load();
    expect(reportSpy.calls.count()).toBe(6);
  });

  it('summary cards show the total, the last scan status and its score band', () => {
    listStatus = 'completed';
    const fixture = setup();
    expect(reportSpy).not.toHaveBeenCalled(); // completedAt null: never scanned
    listSpy.and.returnValue(of({ items: [{ ...inv('completed'), completedAt: '2026-01-02T00:00:00Z' }], page: 1, limit: 10, total: 1 }));
    fixture.componentInstance.load();
    fixture.detectChanges();
    const text = (id: string) => (fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement).textContent!.replace(/\s+/g, ' ').trim();
    expect(text('stat-total')).toBe('1');
    expect(text('stat-last')).toBe('✓ completed');
    expect(text('stat-band')).toBe('● High · 62');
  });

  it('formatElapsed', () => {
    expect(formatElapsed(0)).toBe('0m 00s');
    expect(formatElapsed(65_000)).toBe('1m 05s');
    expect(formatElapsed(3_725_000)).toBe('1h 02m 05s');
    expect(formatElapsed(-5)).toBe('0m 00s');
    expect(formatElapsed(NaN)).toBe('0m 00s');
  });
});
