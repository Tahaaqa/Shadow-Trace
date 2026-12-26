import { Component, DestroyRef, Injector, afterNextRender, inject, signal, DOCUMENT, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { ReportService } from '../../core/report/report.service';
import { InvestigationReport, ReportFinding } from '../../core/report/report.models';
import {
  Arc,
  CoverageChip,
  NO_BREACH_NOTE,
  RelatedFinding,
  bandView,
  coverageView,
  clampScore,
  deltaView,
  findingAnchorId,
  gaugeNeedle,
  sparkline,
  Sparkline,
  priorityView,
  relatedFindings,
  scoreToArc,
  uniqueRecommendations,
  validDate,
} from '../../core/report/report.utils';
import { safeExternalUrl } from '../../core/graph/graph.utils';
import { finiteOrNull, formatNumber, isObjectId, truncate } from '../../core/text.utils';

interface ComponentRow {
  domId: string;
  label: string;
  weight: string;
  value: string;
  weighted: string;
  barPct: number;
  contributions: Array<{ label: string; points: string }>;
}

interface FindingRow {
  key: string;
  anchorId: string | null;
  category: string;
  severity: string;
  title: string;
  source: string;
  confidence: string;
  date: string | null;
  url: string | null;
}

interface RecView {
  key: string;
  priority: { icon: string; text: string };
  title: string;
  description: string;
  affected: string;
  related: RelatedFinding[];
}

interface ReportView {
  disclaimer: string;
  synthetic: boolean;
  generatedAt: string | null;
  modelVersion: string;
  score: {
    value: string;
    arc: Arc;
    needle: { x: number; y: number };
    band: { icon: string; text: string };
    bandClass: string;
    confidenceLevel: string;
    confidencePct: string;
    sources: string;
    limitedEvidence: boolean;
  };
  components: ComponentRow[];
  previous: { value: string; band: string; at: string | null } | null;
  delta: { arrow: string; text: string; label: string };
  history: Array<{ at: string | null; from: string; to: string }>;
  spark: Sparkline | null;
  findings: FindingRow[];
  recommendations: RecView[];
  coverage: CoverageChip[];
  noBreach: boolean;
  truncated: boolean;
}

const DEFAULT_DISCLAIMER = 'Estimated, probabilistic exposure for educational use. Findings are not facts about a real person.';
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const text = (v: unknown, max: number, fallback = ''): string => {
  const t = truncate(typeof v === 'string' ? v.trim() : '', max);
  return t || fallback;
};
const pct = (v: unknown): string => {
  const n = finiteOrNull(v);
  return n === null ? 'n/a' : `${Math.round(n * 100)}%`;
};

/** Sanitises the API response into display strings; never throws on odd values. */
export const toReportView = (r: InvestigationReport): ReportView => {
  const score = r?.score ?? ({} as InvestigationReport['score']);
  const confidence = score?.confidence ?? ({} as InvestigationReport['score']['confidence']);
  const findings = arr<ReportFinding>(r?.findings);
  const band = bandView(score?.band);
  const scoreValue = finiteOrNull(score?.value);

  return {
    disclaimer: text(r?.disclaimer, 500, DEFAULT_DISCLAIMER),
    synthetic: r?.mode === 'synthetic',
    generatedAt: validDate(r?.generatedAt),
    modelVersion: text(r?.modelVersion, 40, 'n/a'),
    score: {
      value: scoreValue === null ? 'n/a' : formatNumber(clampScore(scoreValue)),
      arc: scoreToArc(scoreValue ?? 0),
      needle: gaugeNeedle(scoreValue ?? 0),
      band,
      bandClass: band.text.toLowerCase(),
      confidenceLevel: ['low', 'medium', 'high'].includes(confidence?.level as string) ? (confidence.level as string) : 'n/a',
      confidencePct: pct(confidence?.value),
      sources: formatNumber(confidence?.independentSources),
      limitedEvidence: confidence?.limitedEvidence === true,
    },
    components: arr<InvestigationReport['score']['components'][number]>(score?.components).map((c, i) => ({
      domId: `component-${i}`,
      label: text(c?.label, 60, 'Component'),
      weight: pct(c?.weight),
      value: formatNumber(c?.value, 1),
      weighted: formatNumber(c?.weighted, 1),
      barPct: clampScore(c?.value),
      contributions: arr<{ label: unknown; points: unknown }>(c?.contributions).map((ct) => ({
        label: text(ct?.label, 120, 'Item'),
        points: formatNumber(ct?.points, 2),
      })),
    })),
    previous: r?.previous
      ? { value: formatNumber(r.previous.value), band: bandView(r.previous.band).text, at: validDate(r.previous.at) }
      : null,
    delta: deltaView(r?.delta),
    history: arr<{ at: unknown; from: unknown; to: unknown }>(r?.history)
      .slice(0, 10)
      .map((h) => ({ at: validDate(h?.at), from: formatNumber(h?.from), to: formatNumber(h?.to) })),
    // API history is newest first; the sparkline reads oldest to newest
    spark: sparkline(arr<{ to: unknown }>(r?.history).slice(0, 10).map((h) => h?.to).reverse()),
    findings: findings.map((f, i) => ({
      key: typeof f?.id === 'string' ? f.id : `row-${i}`,
      anchorId: findingAnchorId(f?.id),
      category: text(f?.category, 40, 'n/a'),
      severity: text(f?.severity, 20, 'n/a'),
      title: text(f?.title, 160, 'Untitled finding'),
      source: text(f?.source, 60, 'n/a'),
      confidence: pct(f?.confidence),
      date: validDate(f?.discoveredAt),
      url: typeof f?.sourceUrl === 'string' ? safeExternalUrl(f.sourceUrl) : null,
    })),
    recommendations: uniqueRecommendations(r?.recommendations).map((rec, i) => {
      const affected = finiteOrNull(rec.affectedCount);
      return {
        key: typeof rec.id === 'string' && rec.id ? rec.id : `rec-${i}`,
        priority: priorityView(rec.priority),
        title: text(rec.title, 120),
        description: text(rec.description, 600),
        affected: affected === null ? 'n/a' : String(Math.max(0, Math.round(affected))),
        related: relatedFindings(rec, findings),
      };
    }),
    coverage: coverageView(r?.coverage),
    noBreach: !findings.some((f) => f?.category === 'breach'),
    truncated: r?.truncated === true,
  };
};

@Component({
  selector: 'app-report-page',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <section class="card">
      <div class="topbar">
        <div><span class="eyebrow">Evidence report</span><h1>Exposure report</h1></div>
        @if (validId()) {
          <nav class="actions no-print" aria-label="Investigation pages">
            <a [routerLink]="['/graph', id()]">Graph</a>
            <a [routerLink]="['/timeline', id()]">Timeline</a>
            <a routerLink="/investigation">Back to investigations</a>
            <button type="button" class="print-btn" (click)="print()" [disabled]="!view() || exporting()">
              {{ exporting() ? 'Preparing print...' : 'Print / save as PDF' }}
            </button>
          </nav>
        }
      </div>
      @if (exportFailed()) {
        <p class="error no-print" role="alert">Export could not be recorded</p>
      }
      @if (loading()) {
        <p class="muted" role="status" aria-live="polite">Loading report...</p>
      }
      @if (notFound()) {
        <p class="error" role="alert">Investigation not found. <a routerLink="/investigation">Back to investigations</a></p>
      }
      @if (error()) {
        <div>
          <p class="error" role="alert">{{ error() }}</p>
          <button type="button" (click)="load()">Retry</button>
        </div>
      }
    </section>
    
    @if (view(); as v) {
      <section class="disclaimer" role="note" aria-label="Disclaimer">
        <span class="stamp edu" aria-hidden="true">Educational use</span>
        @if (v.synthetic) {
          <span class="synthetic">Synthetic data</span>
        }
        <p>{{ v.disclaimer }}</p>
      </section>
      <section class="card pinned score-card" aria-labelledby="score-title">
        <span class="stamp stamp-in big-stamp no-print" [ngClass]="'band-' + v.score.bandClass" aria-hidden="true">{{ v.score.band.text }} exposure</span>
        <h2 id="score-title">Exposure score</h2>
        <div class="score">
          <svg viewBox="0 0 200 112" class="gauge" role="img" [attr.aria-label]="'Exposure score ' + v.score.value + ' out of 100, band ' + v.score.band.text">
            <defs>
              <linearGradient id="gauge-grad" gradientUnits="userSpaceOnUse" x1="20" y1="0" x2="180" y2="0">
                <stop offset="0%" class="g-low" />
                <stop offset="45%" class="g-moderate" />
                <stop offset="70%" class="g-high" />
                <stop offset="100%" class="g-critical" />
              </linearGradient>
            </defs>
            <path [attr.d]="track" fill="none" class="gauge-track" stroke-width="16" stroke-linecap="round" />
            @if (v.score.arc.value > 0) {
              <path [attr.d]="v.score.arc.path" fill="none" class="arc" [ngClass]="'arc-' + v.score.bandClass" stroke="url(#gauge-grad)" stroke-width="16" stroke-linecap="round" />
            }
            <line class="needle" x1="100" y1="100" [attr.x2]="v.score.needle.x" [attr.y2]="v.score.needle.y" stroke-width="3" stroke-linecap="round" />
            <circle class="needle-hub" cx="100" cy="100" r="5" />
            <text x="100" y="80" text-anchor="middle" class="gauge-num">{{ v.score.value }}</text>
            <text x="20" y="110" text-anchor="middle" class="gauge-tick">0</text>
            <text x="180" y="110" text-anchor="middle" class="gauge-tick">100</text>
          </svg>
          <dl class="facts">
            <dt>Score</dt><dd><strong class="score-num">{{ v.score.value }}</strong> / 100</dd>
            <dt>Band</dt><dd class="band"><span class="stamp" [ngClass]="'band-' + v.score.bandClass"><span aria-hidden="true">{{ v.score.band.icon }}</span> {{ v.score.band.text }}</span></dd>
            <dt>Confidence</dt><dd>{{ v.score.confidenceLevel }} ({{ v.score.confidencePct }}, {{ v.score.sources }} independent source(s))</dd>
            <dt>Generated</dt><dd>{{ v.generatedAt ? (v.generatedAt | date: 'medium') : 'n/a' }} · model {{ v.modelVersion }}</dd>
          </dl>
        </div>
        @if (v.score.limitedEvidence) {
          <p class="warning limited-evidence" role="note">
            <span aria-hidden="true">⚠</span> Based on fewer than two independent sources
          </p>
        }
        @if (v.truncated) {
          <p class="notice">The data was truncated by the API; the report covers only part of it.</p>
        }
      </section>
      <section class="card" aria-labelledby="coverage-title">
        <h2 id="coverage-title">Sources checked</h2>
        @if (v.coverage.length === 0) {
          <p class="muted">No source information for the latest scan.</p>
        } @else {
          <ul class="chips" data-testid="coverage">
            @for (c of v.coverage; track c.key) {
              <li class="chip" [ngClass]="'chip-' + c.statusClass">
                <span aria-hidden="true">{{ c.icon }}</span> {{ c.label }}: {{ c.status }}
              </li>
            }
          </ul>
        }
        @if (v.noBreach) {
          <p class="notice" role="note" data-testid="no-breach-note">{{ noBreachNote }}</p>
        }
      </section>
      <section class="card" aria-labelledby="components-title">
        <h2 id="components-title">Score components</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Component</th><th>Weight</th><th>Value (0–100)</th><th>Weighted points</th><th class="bar-col">Level</th></tr>
            </thead>
            <tbody>
              @for (c of v.components; track c) {
                <tr>
                  <td>
                    <button type="button" class="expand" (click)="toggle(c.domId)" [attr.aria-expanded]="isExpanded(c.domId)" [attr.aria-controls]="c.domId">
                      <span aria-hidden="true">{{ isExpanded(c.domId) ? '▾' : '▸' }}</span> {{ c.label }}
                    </button>
                  </td>
                  <td>{{ c.weight }}</td>
                  <td>{{ c.value }}</td>
                  <td>{{ c.weighted }}</td>
                  <td class="bar-col">
                    <div class="bar" aria-hidden="true"><div class="bar-fill" [style.width.%]="c.barPct"></div></div>
                  </td>
                </tr>
                <tr [id]="c.domId" [hidden]="!isExpanded(c.domId)" class="contrib-row">
                  <td colspan="5">
                    @if (c.contributions.length === 0) {
                      <p class="muted">No contributions.</p>
                    }
                    @if (c.contributions.length > 0) {
                      <ul>
                        @for (ct of c.contributions; track ct) {
                          <li>{{ ct.label }}: {{ ct.points }} points</li>
                        }
                      </ul>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
      <section class="card" aria-labelledby="change-title">
        <h2 id="change-title">Change</h2>
        <p>
          Previous score:
          <strong>{{ v.previous ? v.previous.value : 'n/a' }}</strong>
          @if (v.previous) {
            <span> ({{ v.previous.band }}@if (v.previous.at) {
              , {{ v.previous.at | date: 'medium' }}
            })</span>
          }
        </p>
        <p class="delta">
          Change: <span aria-hidden="true">{{ v.delta.arrow }}</span> <strong>{{ v.delta.text }}</strong> <span class="muted">({{ v.delta.label }})</span>
        </p>
        <h3>Score history (last 10)</h3>
        @if (v.spark; as sp) {
          <svg class="spark" viewBox="0 0 160 40" role="img" [attr.aria-label]="'Score trend over the last ' + v.history.length + ' changes, from ' + sp.min + ' to ' + sp.max">
            <polyline [attr.points]="sp.points" fill="none" class="spark-line" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
            <circle [attr.cx]="sp.last.x" [attr.cy]="sp.last.y" r="3" class="spark-dot" />
          </svg>
        }
        @if (v.history.length === 0) {
          <p class="muted">No history yet.</p>
        }
        @if (v.history.length > 0) {
          <ol class="history">
            @for (h of v.history; track h) {
              <li>
                {{ h.at ? (h.at | date: 'medium') : 'n/a' }}: {{ h.from }} → {{ h.to }}
              </li>
            }
          </ol>
        }
      </section>
      <section class="card" aria-labelledby="recs-title">
        <h2 id="recs-title">Recommendations</h2>
        @if (v.recommendations.length === 0) {
          <p class="muted">No recommendations.</p>
        }
        <ul class="recs">
          @for (r of v.recommendations; track trackKey($index, r)) {
            <li class="rec exhibit">
              <div class="rec-head">
                <span class="priority" [ngClass]="'priority-' + r.priority.text.split(' ')[0].toLowerCase()"><span aria-hidden="true">{{ r.priority.icon }}</span> {{ r.priority.text }}</span>
                <h3 class="rec-title">{{ r.title }}</h3>
              </div>
              <p>{{ r.description }}</p>
              <p class="muted">Affects {{ r.affected }} item(s)</p>
              @if (r.related.length > 0) {
                <ul class="related" aria-label="Related findings">
                  @for (rf of r.related; track rf) {
                    <li>
                      @if (rf.anchor) {
                        <a [routerLink]="['/report', id()]" [fragment]="rf.anchor">{{ rf.title }}</a>
                      } @else {
                        <span class="muted">{{ rf.title }}</span>
                      }
                    </li>
                  }
                </ul>
              }
            </li>
          }
        </ul>
      </section>
      <section class="card" aria-labelledby="findings-title">
        <div class="topbar">
          <h2 id="findings-title">Findings</h2>
          <a class="no-print" [routerLink]="['/graph', id()]">View these findings in the graph</a>
        </div>
        @if (v.findings.length === 0) {
          <p class="muted">No findings.</p>
        }
        @if (v.findings.length > 0) {
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Category</th><th>Severity</th><th>Title</th><th>Source</th><th>Confidence</th><th>Date</th><th>Link</th></tr>
              </thead>
              <tbody>
                @for (f of v.findings; track trackKey($index, f)) {
                  <tr [attr.id]="f.anchorId" class="finding-row">
                    <td>{{ f.category }}</td>
                    <td><span class="stamp sev-{{ f.severity }}"><span aria-hidden="true">{{ sevIcon(f.severity) }}</span> {{ f.severity }}</span></td>
                    <td>{{ f.title }}</td>
                    <td>{{ f.source }}</td>
                    <td>{{ f.confidence }}</td>
                    <td>{{ f.date ? (f.date | date: 'mediumDate') : 'n/a' }}</td>
                    <td>
                      @if (f.url) {
                        <a class="source-link" [href]="f.url" target="_blank" rel="noopener noreferrer">Source</a>
                      }
                      @if (!f.url) {
                        <span class="muted">no link</span>
                      }
                      <a class="no-print graph-link" [routerLink]="['/graph', id()]">Graph</a>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    }
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .topbar { display:flex; justify-content:space-between; align-items:center; gap:var(--sp-3); flex-wrap:wrap; }
      h1, h2 { margin:var(--sp-1) 0; }
      .disclaimer { position:relative; border:2px dashed var(--warning); background:var(--surface-2); border-radius:var(--radius); padding:var(--sp-3) var(--sp-4); margin-bottom:var(--sp-4); }
      .edu { float:right; color:var(--warning); margin:0 0 var(--sp-2) var(--sp-3); }
      .score-card { overflow:hidden; }
      .big-stamp { position:absolute; top:var(--sp-5); right:var(--sp-4); font-size:var(--fs-lg); padding:0.2rem 0.8rem; border-width:5px; opacity:0.85; transform:rotate(-9deg); pointer-events:none; }
      .big-stamp.stamp-in { animation-name:st-stamp-big; }
      @keyframes st-stamp-big { from { opacity:0; transform:rotate(-20deg) scale(2.2); } to { opacity:0.85; transform:rotate(-9deg) scale(1); } }
      .band-low { color:var(--success); } .band-moderate { color:var(--warning); } .band-high { color:var(--danger); } .band-critical { color:var(--critical); }
      @media (max-width: 640px) { .big-stamp { position:static; display:inline-flex; margin-bottom:var(--sp-2); } }
      .disclaimer p { margin:var(--sp-1) 0 0; }
      .synthetic { display:inline-block; border:1px solid var(--info); color:var(--info); border-radius:var(--radius-pill); padding:0.05rem 0.6rem; font-size:var(--fs-sm); font-weight:700; }
      .score { display:flex; gap:var(--sp-5); align-items:center; flex-wrap:wrap; }
      .gauge { width:260px; max-width:100%; }
      .gauge-track { stroke:var(--surface-3); }
      .gauge-num { font-size:28px; font-weight:700; fill:var(--text); }
      .gauge-tick { font-size:9px; fill:var(--text-muted); }
      .g-low { stop-color:var(--success); } .g-moderate { stop-color:var(--warning); } .g-high { stop-color:var(--danger); } .g-critical { stop-color:var(--critical); }
      .needle { stroke:var(--text); }
      .needle-hub { fill:var(--text); }
      .facts { display:grid; grid-template-columns:auto 1fr; gap:var(--sp-1) var(--sp-3); margin:0; }
      .facts dt { font-weight:700; color:var(--text-muted); }
      .facts dd { margin:0; }
      .band { font-weight:700; }
      .warning { border:1px solid var(--warning); background:var(--surface-2); padding:var(--sp-2) var(--sp-3); border-radius:var(--radius-sm); }
      .notice { background:var(--surface-2); border:1px solid var(--border); padding:var(--sp-2) var(--sp-3); border-radius:var(--radius-sm); }
      .chips { list-style:none; padding:0; margin:0 0 var(--sp-2); display:flex; flex-wrap:wrap; gap:var(--sp-2); }
      .chip-completed { border-color:var(--success); color:var(--success); }
      .chip-failed { border-color:var(--danger); color:var(--danger); }
      .chip-skipped { border-style:dashed; color:var(--text-muted); }
      .table-wrap { overflow-x:auto; }
      .expand { border:none; background:none; padding:0; text-align:left; font-weight:600; color:var(--text); }
      .bar-col { width:30%; }
      .bar { background:var(--surface-3); height:0.6rem; border-radius:var(--radius-pill); overflow:hidden; min-width:80px; }
      .bar-fill { background:linear-gradient(90deg, var(--primary), var(--primary-strong)); height:100%; border-radius:inherit; }
      .contrib-row td { background:var(--surface-2); }
      .spark { width:200px; height:50px; display:block; margin:var(--sp-2) 0; }
      .spark-line { stroke:var(--primary); }
      .spark-dot { fill:var(--primary); }
      .recs { list-style:none; padding:0; margin:0; display:grid; gap:var(--sp-3); }
      .rec { border:1px solid var(--border); border-left:4px solid var(--thread); border-radius:var(--radius); padding:var(--sp-3) var(--sp-4); background:var(--surface-2); }
      .rec-head { display:flex; gap:var(--sp-3); align-items:baseline; flex-wrap:wrap; }
      .rec-title { margin:0; font-size:var(--fs-lg); }
      .priority { font-weight:700; font-size:var(--fs-sm); }
      .priority-high { color:var(--danger); } .priority-medium { color:var(--warning); } .priority-low { color:var(--info); }
      .related { margin:var(--sp-1) 0 0; }
      .finding-row td { overflow-wrap:anywhere; }
      .finding-row a + a { margin-left:var(--sp-2); }
      .finding-row:target { outline:2px solid var(--focus); }
      @media print { .needle, .needle-hub { stroke:#000; fill:#000; } .gauge-num { fill:#000; } }
    `,
  ],
})
export class ReportPage {
  private readonly route = inject(ActivatedRoute);
  private readonly reports = inject(ReportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  readonly track = scoreToArc(100).path;

  sevIcon(severity: string): string {
    return ({ critical: '⚠', high: '▲', medium: '■', low: '▽' } as Record<string, string>)[severity] ?? '•';
  }
  readonly id = signal('');
  readonly validId = signal(false);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly notFound = signal(false);
  readonly view = signal<ReportView | null>(null);
  readonly noBreachNote = NO_BREACH_NOTE;
  readonly expanded = signal<ReadonlySet<string>>(new Set());
  readonly exporting = signal(false);
  readonly exportFailed = signal(false);
  private sub?: Subscription;
  private exportSub?: Subscription;

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('id') ?? '';
      this.id.set(id);
      this.view.set(null);
      this.expanded.set(new Set());
      if (!isObjectId(id)) {
        this.validId.set(false);
        this.notFound.set(true);
        return;
      }
      this.validId.set(true);
      this.notFound.set(false);
      this.load();
    });
    this.destroyRef.onDestroy(() => {
      this.sub?.unsubscribe();
      this.exportSub?.unsubscribe();
    });
  }

  trackKey = (_: number, x: { key: string }) => x.key;

  isExpanded(id: string): boolean {
    return this.expanded().has(id);
  }

  toggle(id: string): void {
    const next = new Set(this.expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.expanded.set(next);
  }

  /**
   * Records the export once (button disabled while the request runs, 3 s timeout), then prints.
   * If recording fails, printing still happens and a message is shown.
   */
  print(): void {
    if (this.exporting() || !this.validId()) return;
    this.exporting.set(true);
    this.exportFailed.set(false);
    let settled = false;
    const finish = (recorded: boolean) => {
      if (settled) return;
      settled = true;
      this.exporting.set(false);
      this.exportFailed.set(!recorded);
      this.document.defaultView?.print();
    };
    this.exportSub?.unsubscribe();
    this.exportSub = this.reports.recordExport(this.id()).subscribe({
      next: () => finish(true),
      complete: () => finish(true),
      error: () => finish(false),
    });
  }

  /** A deep link (e.g. from the timeline) arrives before the rows exist; scroll once they are rendered. */
  private scrollToFragment(): void {
    const frag = this.route.snapshot.fragment;
    if (!frag || !/^finding-[0-9a-fA-F]{24}$/.test(frag)) return;
    afterNextRender(() => this.document.getElementById(frag)?.scrollIntoView(), { injector: this.injector });
  }

  load(): void {
    if (!this.validId()) return;
    this.sub?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.sub = this.reports.getReport(this.id()).subscribe({
      next: (report) => {
        this.view.set(toReportView(report));
        this.loading.set(false);
        this.scrollToFragment();
      },
      error: (err: unknown) => {
        this.loading.set(false);
        this.view.set(null);
        if (err instanceof HttpErrorResponse && err.status === 404) {
          this.notFound.set(true);
          return;
        }
        this.error.set('Failed to load the report');
      },
    });
  }
}
