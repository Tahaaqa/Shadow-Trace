import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { HttpErrorResponse, provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { ReportPage } from './report.page';
import { ReportService } from '../../core/report/report.service';
import { InvestigationReport } from '../../core/report/report.models';

const INV = 'cccccccccccccccccccccccc';
const F1 = '111111111111111111111111';
const F2 = '222222222222222222222222';
const UNKNOWN = '999999999999999999999999';

const baseReport = (overrides: Partial<InvestigationReport> = {}): InvestigationReport => ({
  investigationId: INV,
  generatedAt: '2026-01-01T00:00:00.000Z',
  modelVersion: 'v1',
  mode: 'synthetic',
  disclaimer: 'Estimated, probabilistic exposure for educational use. Findings are not facts about a real person.',
  score: {
    value: 62,
    band: 'High',
    confidence: { level: 'medium', value: 0.8, independentSources: 1, limitedEvidence: true },
    components: ['breach', 'linkability', 'sensitivity', 'visibility', 'recency'].map((key, i) => ({
      key, label: `Label ${key}`, weight: 0.2, value: 10 * (i + 1), weighted: 2 * (i + 1),
      contributions: [{ refType: 'finding', refId: F1, label: `Contribution ${key}`, points: 1.5 }],
    })),
  },
  previous: null,
  delta: null,
  history: [{ at: '2026-01-01T00:00:00.000Z', from: null, to: 62 }],
  findings: [
    { id: F1, entityId: 'e1', category: 'breach', severity: 'high', title: 'Evil finding', source: 'synthetic-scan', sourceUrl: 'javascript:alert(1)', confidence: 0.9, discoveredAt: '2026-01-01T00:00:00.000Z' },
    { id: F2, entityId: 'e2', category: 'exposure', severity: 'medium', title: 'Good finding', source: 'synthetic-scan', sourceUrl: 'https://profiles.example.com/x', confidence: 0.8, discoveredAt: '2026-01-01T00:00:00.000Z' },
  ],
  recommendations: [
    { id: 'breach-credential-reset', ruleId: 'breach-credential-reset', title: 'Reset breached credentials and enable MFA', description: 'desc', priority: 'high', findingIds: [F1, UNKNOWN], entityIds: [], affectedCount: 2 },
    { id: 'dup-rule', ruleId: 'dup-rule', title: 'Reset breached credentials and enable MFA', description: 'dup', priority: 'medium', findingIds: [], entityIds: [], affectedCount: 0 },
    { id: 'exposure-profile-privacy', ruleId: 'exposure-profile-privacy', title: 'Review profile privacy', description: 'desc2', priority: 'low', findingIds: [F2], entityIds: [], affectedCount: 1 },
  ],
  truncated: false,
  ...overrides,
});

describe('ReportPage', () => {
  let recordExport: jasmine.Spy;
  const setup = (report: InvestigationReport, exportResult: () => Observable<void> = () => of(undefined)) => {
    recordExport = jasmine.createSpy('recordExport').and.callFake(exportResult);
    TestBed.configureTestingModule({
      imports: [ReportPage],
      providers: [
        provideRouter([]),
        { provide: ReportService, useValue: { getReport: () => of(report), recordExport } },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: INV })), snapshot: { fragment: null } } },
      ],
    });
    const fixture: ComponentFixture<ReportPage> = TestBed.createComponent(ReportPage);
    fixture.detectChanges();
    return fixture;
  };
  const el = (f: ComponentFixture<ReportPage>): HTMLElement => f.nativeElement;

  it('a finding with sourceUrl "javascript:alert(1)" renders NO link element; a https one does', () => {
    const f = setup(baseReport());
    const evilRow = el(f).querySelector(`#finding-${F1}`) as HTMLElement;
    const goodRow = el(f).querySelector(`#finding-${F2}`) as HTMLElement;
    expect(evilRow).not.toBeNull();
    expect(evilRow.querySelector('a.source-link')).toBeNull();
    expect(el(f).querySelectorAll('a[href^="javascript"]').length).toBe(0);
    const good = goodRow.querySelector('a.source-link') as HTMLAnchorElement;
    expect(good.getAttribute('href')).toBe('https://profiles.example.com/x');
    expect(good.getAttribute('target')).toBe('_blank');
    expect(good.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows "Sources checked" chips from coverage', () => {
    const f = setup(baseReport({ coverage: [{ provider: 'spiderfoot', status: 'completed', at: '2026-01-01T00:00:00Z' }, { provider: 'xposedornot', status: 'failed', at: '2026-01-01T00:00:00Z' }] }));
    const chips = Array.from(el(f).querySelectorAll('[data-testid="coverage"] .chip')).map((c) => c.textContent!.replace(/\s+/g, ' ').trim());
    expect(chips).toEqual(['✓ SpiderFoot: checked', '✕ XposedOrNot: failed']);
  });

  it('shows the no-breach note only when there are no breach findings', () => {
    const withBreach = setup(baseReport());
    expect(el(withBreach).querySelector('[data-testid="no-breach-note"]')).toBeNull();
    withBreach.destroy();
    TestBed.resetTestingModule();
    const none = setup(baseReport({ findings: baseReport().findings.filter((x) => x.category !== 'breach') }));
    expect(el(none).querySelector('[data-testid="no-breach-note"]')!.textContent!.trim())
      .toBe('No breach data was found in the sources checked. This is not proof the identity is safe.');
  });

  it('shows the limitedEvidence warning only when true', () => {
    const f = setup(baseReport());
    expect(el(f).querySelector('.limited-evidence')?.textContent).toContain('Based on fewer than two independent sources');
    TestBed.resetTestingModule();
    const r = baseReport();
    r.score.confidence.limitedEvidence = false;
    const f2 = setup(r);
    expect(el(f2).querySelector('.limited-evidence')).toBeNull();
  });

  it('a recommendation with an unknown finding id renders without throwing ("other related item")', () => {
    const f = setup(baseReport());
    const firstRec = el(f).querySelector('.rec') as HTMLElement;
    expect(firstRec.textContent).toContain('Evil finding');
    expect(firstRec.textContent).toContain('other related item');
    const link = firstRec.querySelector('.related a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toContain(`#finding-${F1}`);
  });

  it('two recommendations never render the same title', () => {
    const f = setup(baseReport());
    const titles = Array.from(el(f).querySelectorAll('.rec-title')).map((h) => h.textContent!.trim());
    expect(titles.length).toBe(2);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('shows the disclaimer, the synthetic badge, the band as text and five expandable components', () => {
    const f = setup(baseReport());
    expect(el(f).querySelector('.disclaimer')?.textContent).toContain('Findings are not facts about a real person.');
    expect(el(f).querySelector('.synthetic')?.textContent).toContain('Synthetic data');
    expect(el(f).querySelector('.band')?.textContent).toContain('High');
    const buttons = Array.from(el(f).querySelectorAll('button.expand')) as HTMLButtonElement[];
    expect(buttons.length).toBe(5);
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    buttons[0].click();
    f.detectChanges();
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    const row = el(f).querySelector('#' + buttons[0].getAttribute('aria-controls')) as HTMLElement;
    expect(row.hidden).toBeFalse();
    expect(row.textContent).toContain('Contribution breach');
  });

  it('missing numbers display "n/a", never null or NaN, and odd payloads do not throw', () => {
    const r = baseReport({ delta: null, previous: null, history: [{ at: 'garbage', from: null, to: null }] });
    (r.score as any).value = 'x';
    (r.findings[0] as any).confidence = undefined;
    (r.findings[0] as any).discoveredAt = 'not-a-date';
    const f = setup(r);
    const textContent = el(f).textContent!;
    expect(textContent).not.toContain('NaN');
    expect(textContent).not.toMatch(/\bnull\b/);
    expect(textContent).toContain('n/a');
  });

  const printBtn = (f: ComponentFixture<ReportPage>) => el(f).querySelector('button.print-btn') as HTMLButtonElement;

  it('print records the export once, waits for it, then prints; a double click never double-records', () => {
    const pending = new Subject<void>();
    const f = setup(baseReport(), () => pending.asObservable());
    const printSpy = spyOn(window, 'print');
    printBtn(f).click();
    f.detectChanges();
    expect(printBtn(f).disabled).toBeTrue();
    printBtn(f).click();
    f.componentInstance.print();
    expect(recordExport).toHaveBeenCalledOnceWith('cccccccccccccccccccccccc');
    expect(printSpy).not.toHaveBeenCalled();

    pending.next();
    pending.complete();
    f.detectChanges();
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(printBtn(f).disabled).toBeFalse();
    expect(el(f).textContent).not.toContain('Export could not be recorded');
  });

  it('when recording fails it still prints and shows "Export could not be recorded"', () => {
    const f = setup(baseReport(), () => throwError(() => new HttpErrorResponse({ status: 500 })));
    const printSpy = spyOn(window, 'print');
    printBtn(f).click();
    f.detectChanges();
    expect(recordExport).toHaveBeenCalledTimes(1);
    expect(printSpy).toHaveBeenCalledTimes(1);
    const alert = el(f).querySelector('p[role="alert"].no-print') as HTMLElement;
    expect(alert.textContent!.trim()).toBe('Export could not be recorded');
  });
});

describe('ReportService.recordExport + ReportPage print (real service, mocked HTTP)', () => {
  it('posts {format:"print"} once and still prints after the 3 second timeout', fakeAsync(() => {
    TestBed.configureTestingModule({
      imports: [ReportPage],
      providers: [
        provideRouter([]),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: INV })), snapshot: { fragment: null } } },
      ],
    });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(ReportPage);
    f.detectChanges();
    http.expectOne(`${environment.apiUrl}/investigations/${INV}/report`).flush(baseReport());
    f.detectChanges();
    const printSpy = spyOn(window, 'print');

    (f.nativeElement.querySelector('button.print-btn') as HTMLButtonElement).click();
    const req = http.expectOne(`${environment.apiUrl}/investigations/${INV}/report/export`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ format: 'print' });
    tick(2999);
    expect(printSpy).not.toHaveBeenCalled();
    tick(1);
    f.detectChanges();
    expect(req.cancelled).toBeTrue();
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(f.nativeElement.textContent).toContain('Export could not be recorded');
    http.verify();
  }));
});
