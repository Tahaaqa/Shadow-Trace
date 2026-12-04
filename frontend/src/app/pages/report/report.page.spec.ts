import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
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
  const setup = (report: InvestigationReport) => {
    TestBed.configureTestingModule({
      imports: [ReportPage],
      providers: [
        provideRouter([]),
        { provide: ReportService, useValue: { getReport: () => of(report) } },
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

  it('the print button calls window.print()', () => {
    const f = setup(baseReport());
    const spy = spyOn(window, 'print');
    const btn = Array.from(el(f).querySelectorAll('button')).find((b) => b.textContent!.includes('Print')) as HTMLButtonElement;
    btn.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
