import { Component, OnDestroy, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { Subscription, catchError, from, map, mergeMap, of } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { InvestigationService } from '../../core/investigations/investigation.service';
import { Investigation, InvestigationListResponse } from '../../core/investigations/investigation.models';
import { ScanService } from '../../core/scans/scan.service';
import { ALREADY_RUNNING_MESSAGE, ScanState } from '../../core/scans/scan.models';
import { POLL_SCHEDULER, pollUntil } from '../../core/scans/scan.poller';
import { finiteOrNull, formatNumber, truncate } from '../../core/text.utils';
import { ReportService } from '../../core/report/report.service';
import { bandView } from '../../core/report/report.utils';
import { IconComponent } from '../../shared/icon/icon.component';

export const LIST_REFRESH_INTERVAL_MS = 3000;
export const LIST_REFRESH_MAX_POLLS = 200;
export const LIST_REFRESH_MAX_ERRORS = 3;

const KNOWN_STATUSES = ['created', 'running', 'completed', 'failed'];
/** Score chips: at most this many report requests at the same time (one page holds at most 10 rows). */
export const SCORE_CONCURRENCY = 3;

export type ScoreChip =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'ok'; value: string; band: string; icon: string; cls: string };

/** "1m 05s" style elapsed time; never negative. */
export const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m ${sec}s` : `${m}m ${sec}s`;
};

@Component({
  selector: 'app-investigation-page',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink, IconComponent],
  template: `
    <header class="page-head">
      <div>
        <span class="eyebrow">Case board</span>
        <h1>Investigations</h1>
        <p class="muted">Open a case, run a scan, then follow the thread through the graph, timeline and report.</p>
      </div>
    </header>

    <section class="stats" aria-label="Summary">
      <div class="stat card pinned">
        <span class="stat-label"><app-icon name="search" /> Investigations</span>
        @if (loadingList && investigations.length === 0) {
          <span class="skeleton sk-num"></span>
        } @else {
          <span class="stat-value" data-testid="stat-total">{{ total }}</span>
        }
      </div>
      <div class="stat card pinned">
        <span class="stat-label"><app-icon name="activity" /> Last scan</span>
        @if (lastActive(); as last) {
          <span class="stat-value status-{{ badgeClass(last) }}" data-testid="stat-last">
            <span aria-hidden="true">{{ statusIcon(last) || '…' }}</span> {{ displayStatus(last) }}
          </span>
          <span class="muted small">{{ last.label }}</span>
        } @else {
          <span class="stat-value muted">n/a</span>
        }
      </div>
      <div class="stat card pinned">
        <span class="stat-label"><app-icon name="shield-half" /> Current score band</span>
        @if (lastScore(); as s) {
          @if (s.state === 'ok') {
            <span class="stat-value band-{{ s.cls }}" data-testid="stat-band"><span aria-hidden="true">{{ s.icon }}</span> {{ s.band }} · {{ s.value }}</span>
          } @else if (s.state === 'loading') {
            <span class="skeleton sk-num"></span>
          } @else {
            <span class="stat-value muted">n/a</span>
          }
        } @else {
          <span class="stat-value muted">n/a</span>
        }
      </div>
    </section>

    <section class="card new-case">
      <span class="eyebrow">Open a new case</span>
      <h2>New investigation</h2>
      <form [formGroup]="createForm" (ngSubmit)="create()" novalidate class="create-form">
        <div class="row">
          <label>Label
            <input type="text" formControlName="label" />
          </label>
          <label>Type
            <select formControlName="inputType">
              <option value="email">email</option>
              <option value="username">username</option>
              <option value="domain">domain</option>
            </select>
          </label>
          <label>Value
            <input type="text" formControlName="inputValue" />
          </label>
        </div>

        <label class="consent">
          <input type="checkbox" formControlName="consent" />
          <span>I confirm I own this target or am authorized to assess it, and I understand public third-party services will be queried.</span>
        </label>

        @if (errorMessage) {
          <div class="error" role="alert">{{ errorMessage }}</div>
        }
        <div class="actions">
          <button type="submit" [disabled]="loadingCreate || createForm.invalid || !createForm.controls.consent.value">New investigation</button>
        </div>
      </form>
    </section>

    <section aria-labelledby="list-title">
      <h2 id="list-title">Your investigations</h2>
      @if (listError) {
        <div class="error" role="alert">{{ listError }}</div>
      }
      @if (loadingList) {
        <p class="visually-hidden" role="status" aria-live="polite">Loading investigations...</p>
      }
      @if (loadingList && investigations.length === 0) {
        <div class="grid" aria-hidden="true">
          @for (i of [1, 2, 3]; track i) {
            <div class="inv card folder"><span class="skeleton sk-title"></span><span class="skeleton sk-line"></span><span class="skeleton sk-line short"></span></div>
          }
        </div>
      }
      @if (!loadingList && investigations.length === 0 && !listError) {
        <div class="empty card">
          <span class="empty-icon" aria-hidden="true"><app-icon name="search" [size]="40" /></span>
          <p><strong>No investigations yet.</strong></p>
          <p class="muted">Create one above with an email, username or domain you own or are authorized to assess, then run a scan.</p>
        </div>
      }

      @if (investigations.length > 0) {
        <div class="grid">
          @for (inv of investigations; track inv._id) {
            <article class="inv card folder exhibit" [attr.aria-label]="inv.label">
              <span class="case-no eyebrow" aria-hidden="true">Case #{{ inv._id.slice(-6) }}</span>
              <div class="inv-head">
                <h3 class="inv-title">{{ inv.label }}</h3>
                <span [class]="'badge badge-' + badgeClass(inv)" role="status" aria-live="polite" [attr.data-testid]="'status-' + inv._id">
                  @if (displayStatus(inv) === 'running') {
                    <span class="spinner" role="img" aria-label="Scan in progress"></span>
                  }
                  <span class="badge-icon" aria-hidden="true">{{ statusIcon(inv) }}</span>
                  <span class="badge-text">{{ displayStatus(inv) }}</span>
                </span>
              </div>
              <p class="inv-target"><span class="chip">{{ inv.inputType }}</span> <span class="mono value">{{ inv.inputValue }}</span></p>

              <dl class="inv-meta">
                <div><dt>Score</dt>
                  <dd>
                    @let sc = scores[inv._id];
                    @switch (sc?.state) {
                      @case ('ok') { @if (sc?.state === 'ok') { <span class="chip band-{{ sc.cls }}" [attr.data-testid]="'score-' + inv._id"><span aria-hidden="true">{{ sc.icon }}</span> {{ sc.value }} · {{ sc.band }}</span> } }
                      @case ('loading') { <span class="skeleton sk-chip" aria-label="Loading score"></span> }
                      @default { <span class="muted">n/a</span> }
                    }
                  </dd>
                </div>
                <div><dt>Last scan</dt><dd>{{ inv.completedAt ? (inv.completedAt | date: 'medium') : 'Never' }}</dd></div>
              </dl>

              @if (displayStatus(inv) === 'running') {
                <div class="progress" role="status" aria-live="off">
                  <div class="bar" aria-hidden="true"><span></span></div>
                  <span class="small">Scanning… {{ elapsed(inv._id) }} elapsed. Real scans usually take 1 to 3 minutes.</span>
                </div>
              }
              @if (rowMessages[inv._id]; as m) {
                <div [attr.role]="m.alert ? 'alert' : 'status'" [attr.aria-live]="m.alert ? null : 'polite'" [class.error]="m.alert" [class.muted]="!m.alert" class="row-msg">{{ m.text }}</div>
              }

              @if (pendingDeleteId !== inv._id) {
                <div class="actions">
                  <button type="button" class="run-scan primary" (click)="runScan(inv)" [disabled]="runDisabled(inv)" [attr.data-testid]="'run-' + inv._id"><app-icon name="play" [size]="16" /> Run scan</button>
                  <a [routerLink]="['/graph', inv._id]"><app-icon name="network" [size]="16" /> Graph</a>
                  <a [routerLink]="['/timeline', inv._id]"><app-icon name="clock" [size]="16" /> Timeline</a>
                  <a [routerLink]="['/report', inv._id]"><app-icon name="file-text" [size]="16" /> Report</a>
                  <button type="button" class="danger" (click)="confirm(inv._id)" [disabled]="loadingDeleteId === inv._id">Delete</button>
                </div>
              } @else {
                <div class="actions">
                  <button type="button" class="danger" (click)="remove(inv._id)" [disabled]="loadingDeleteId === inv._id">Confirm delete</button>
                  <button type="button" (click)="cancelConfirm()" [disabled]="loadingDeleteId === inv._id">Cancel</button>
                </div>
              }
            </article>
          }
        </div>
      }

      <div class="actions pager">
        <button type="button" (click)="prevPage()" [disabled]="page <= 1 || loadingList">Previous</button>
        <span class="muted">Page {{ page }} / {{ totalPages }}</span>
        <button type="button" (click)="nextPage()" [disabled]="page >= totalPages || loadingList">Next</button>
      </div>
    </section>
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .page-head { display:flex; justify-content:space-between; align-items:flex-end; gap:var(--sp-3); margin-bottom:var(--sp-5); }
      .page-head h1 { margin:var(--sp-1) 0 0; }
      .page-head p { margin:var(--sp-1) 0 0; max-width:60ch; }
      .stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:var(--sp-4); margin-bottom:var(--sp-5); }
      .small { font-size:var(--fs-sm); }
      .new-case h2 { margin-top:var(--sp-1); }
      .create-form { display:grid; gap:var(--sp-3); }
      .create-form label { display:grid; gap:var(--sp-1); color:var(--text-muted); font-size:var(--fs-sm); }
      .consent { display:flex !important; gap:var(--sp-2); align-items:flex-start; color:var(--text) !important; font-size:var(--fs-md) !important; }
      .consent input { width:auto; margin-top:0.3rem; }
      .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:var(--sp-5) var(--sp-4); padding-top:var(--sp-3); }
      .inv { display:flex; flex-direction:column; gap:var(--sp-2); margin:0; border-top-left-radius:0; border-left:4px solid var(--thread); }
      .inv-head { display:flex; justify-content:space-between; gap:var(--sp-2); align-items:flex-start; }
      .inv-title { margin:0; font-size:var(--fs-lg); overflow-wrap:anywhere; }
      .inv-target { margin:0; display:flex; gap:var(--sp-2); align-items:center; min-width:0; }
      .value { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-muted); }
      .inv-meta { display:grid; grid-template-columns:1fr 1fr; gap:var(--sp-2); margin:0; padding:var(--sp-2) 0; border-top:1px dashed var(--border); border-bottom:1px dashed var(--border); }
      .inv-meta dt { font-family:var(--font-display); font-size:var(--fs-xs); color:var(--text-muted); text-transform:uppercase; letter-spacing:0.1em; }
      .inv-meta dd { margin:0; font-size:var(--fs-sm); }
      .actions a { display:inline-flex; gap:var(--sp-1); align-items:center; padding:0.3rem 0.5rem; border-radius:var(--radius-sm); text-decoration:none; transition:background var(--dur) ease; }
      .actions a:hover { background:var(--surface-2); text-decoration:underline; }
      .actions button { display:inline-flex; gap:var(--sp-1); align-items:center; }
      button.danger { color:var(--danger); border-color:var(--danger); background:transparent; margin-left:auto; }
      .empty { text-align:center; padding:var(--sp-6) var(--sp-4); color:var(--text-muted); }
      .empty p { margin:var(--sp-2) 0 0; }
      .pager { margin-top:var(--sp-5); justify-content:center; }
      /* status badge as a rubber stamp */
      .badge { display:inline-flex; align-items:center; gap:0.3rem; padding:0.05rem 0.5rem; border:3px double currentColor; border-radius:var(--radius-sm); font-family:var(--font-display); font-weight:700; font-size:var(--fs-xs); text-transform:uppercase; letter-spacing:0.1em; white-space:nowrap; transform:rotate(-4deg); color:var(--text-muted); }
      .badge-running, .status-running { color:var(--info); }
      .badge-completed, .status-completed { color:var(--success); }
      .badge-failed, .status-failed { color:var(--danger); }
      .band-low { color:var(--success); border-color:var(--success); }
      .band-moderate { color:var(--warning); border-color:var(--warning); }
      .band-high { color:var(--danger); border-color:var(--danger); }
      .band-critical { color:var(--critical); border-color:var(--critical); }
      .progress { display:grid; gap:var(--sp-1); }
      /* scan progress: a red thread being pulled along */
      .bar { height:6px; background:var(--surface-3); border-radius:var(--radius-pill); overflow:hidden; }
      .bar span { display:block; height:100%; width:40%; border-radius:inherit; background:repeating-linear-gradient(90deg, var(--thread) 0 10px, transparent 10px 14px); animation:indeterminate 1.4s ease-in-out infinite; }
      @keyframes indeterminate { from { transform:translateX(-100%); } to { transform:translateX(260%); } }
      @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 3s; } .bar span { animation:none; width:100%; opacity:0.6; } .stat { transform:none !important; } }
      .row-msg { font-size:var(--fs-sm); margin:0; }
      .sk-num { display:block; width:4rem; height:1.75rem; }
      .sk-title { display:block; width:60%; height:1.25rem; }
      .sk-line { display:block; width:90%; height:0.9rem; }
      .sk-line.short { width:45%; }
      .sk-chip { display:inline-block; width:5rem; height:1.2rem; border-radius:var(--radius-pill); }
    `,
  ],
})
export class InvestigationPage implements OnInit, OnDestroy {
  private readonly scanService = inject(ScanService);
  private readonly scheduler = inject(POLL_SCHEDULER);
  private readonly reportService = inject(ReportService);
  /** Score chip per investigation id, keyed by its completedAt so a newer scan refetches. */
  scores: Record<string, ScoreChip> = {};
  private scoreKeys: Record<string, string> = {};
  private scoreSub: Subscription | null = null;
  /** First time each running row was seen (or the scan was started here), for the elapsed time. */
  private runningSince: Record<string, number> = {};
  private now = Date.now();
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** Latest scan state per investigation id, from runAndWatch. */
  scanStates: Record<string, ScanState> = {};
  rowMessages: Record<string, { text: string; alert: boolean }> = {};
  private readonly scanSubs = new Map<string, Subscription>();
  private listRefreshSub: Subscription | null = null;
  private destroyed = false;

  investigations: Investigation[] = [];
  page = 1;
  limit = 10;
  total = 0;
  loadingList = false;
  loadingCreate = false;
  loadingDeleteId: string | null = null;
  pendingDeleteId: string | null = null;
  errorMessage = '';
  listError = '';

  readonly createForm;

  constructor(
    private readonly fb: FormBuilder,
    private readonly investigationsService: InvestigationService
  ) {
    this.createForm = this.fb.nonNullable.group({
      label: ['', [Validators.required, Validators.maxLength(100)]],
      inputType: ['email' as 'email' | 'username' | 'domain', [Validators.required]],
      inputValue: ['', [Validators.required]],
      consent: [false, [Validators.requiredTrue]],
    });
  }

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.scanSubs.forEach((sub) => sub.unsubscribe());
    this.scanSubs.clear();
    this.stopListRefresh();
    this.scoreSub?.unsubscribe();
    this.stopTicker();
  }

  /** The most recently active investigation on this page (latest scan, else latest created). */
  lastActive(): Investigation | null {
    const time = (i: Investigation) => Date.parse(i.completedAt ?? '') || Date.parse(i.createdAt ?? '') || 0;
    return this.investigations.reduce<Investigation | null>((best, i) => (!best || time(i) > time(best) ? i : best), null);
  }

  lastScore(): ScoreChip | null {
    const last = this.lastActive();
    return last ? this.scores[last._id] ?? null : null;
  }

  elapsed(id: string): string {
    const since = this.runningSince[id];
    return formatElapsed(since === undefined ? 0 : this.now - since);
  }

  private updateRunningClock(): void {
    const running = this.investigations.filter((i) => this.displayStatus(i) === 'running').map((i) => i._id);
    for (const id of Object.keys(this.runningSince)) if (!running.includes(id)) delete this.runningSince[id];
    for (const id of running) if (this.runningSince[id] === undefined) this.runningSince[id] = Date.now();
    if (running.length > 0 && !this.ticker && !this.destroyed) {
      this.now = Date.now();
      this.ticker = setInterval(() => {
        this.now = Date.now();
      }, 1000);
    } else if (running.length === 0) {
      this.stopTicker();
    }
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /** Score chips from the existing report endpoint: only scanned rows, only when their last scan changed. */
  private loadScores(): void {
    const todo = this.investigations.filter((inv) => {
      if (!inv.completedAt || inv.status === 'running') return false;
      return this.scoreKeys[inv._id] !== inv.completedAt || !this.scores[inv._id];
    });
    for (const inv of this.investigations) if (!inv.completedAt) this.scores[inv._id] = { state: 'none' };
    if (todo.length === 0 || this.destroyed) return;
    for (const inv of todo) {
      this.scoreKeys[inv._id] = inv.completedAt as string;
      this.scores[inv._id] = { state: 'loading' };
    }
    this.scoreSub?.unsubscribe();
    this.scoreSub = from(todo)
      .pipe(
        mergeMap(
          (inv) =>
            this.reportService.getReport(inv._id).pipe(
              map((r): [string, ScoreChip] => {
                const value = finiteOrNull(r?.score?.value);
                const band = bandView(r?.score?.band);
                return [inv._id, value === null ? { state: 'none' } : { state: 'ok', value: formatNumber(value), band: band.text, icon: band.icon, cls: band.text.toLowerCase() }];
              }),
              catchError(() => of<[string, ScoreChip]>([inv._id, { state: 'none' }]))
            ),
          SCORE_CONCURRENCY
        )
      )
      .subscribe(([id, chip]) => {
        this.scores[id] = chip;
      });
  }

  isWatching(id: string): boolean {
    const st = this.scanStates[id];
    return this.scanSubs.has(id) && !!st && (st.phase === 'starting' || st.phase === 'running');
  }

  /** Status text shown in the badge: created, running, completed, failed (or a truncated unknown value). */
  displayStatus(inv: Investigation): string {
    if (this.isWatching(inv._id)) return 'running';
    const st = this.scanStates[inv._id];
    if (st?.phase === 'completed') return 'completed';
    if (st?.phase === 'failed') return 'failed';
    return typeof inv.status === 'string' && inv.status ? truncate(inv.status, 30) : 'unknown';
  }

  badgeClass(inv: Investigation): string {
    const s = this.displayStatus(inv);
    return KNOWN_STATUSES.includes(s) ? s : 'other';
  }

  statusIcon(inv: Investigation): string {
    switch (this.displayStatus(inv)) {
      case 'completed': return '✓';
      case 'failed': return '✕';
      case 'running': return '';
      case 'created': return '○';
      default: return '?';
    }
  }

  runDisabled(inv: Investigation): boolean {
    return inv.status === 'running' || this.scanSubs.has(inv._id) || this.displayStatus(inv) === 'running';
  }

  runScan(inv: Investigation): void {
    const id = inv._id;
    if (this.destroyed || this.runDisabled(inv)) return;
    delete this.rowMessages[id];
    this.scanStates[id] = { phase: 'starting' };
    this.runningSince[id] = Date.now();
    this.updateRunningClock();
    const sub = new Subscription();
    this.scanSubs.set(id, sub);
    sub.add(
      this.scanService.runAndWatch(id).subscribe({
        next: (state) => this.onScanState(id, state),
        complete: () => {
          if (this.scanSubs.get(id) === sub) this.scanSubs.delete(id);
        },
        error: () => {
          if (this.scanSubs.get(id) === sub) this.scanSubs.delete(id);
          this.rowMessages[id] = { text: 'Something went wrong', alert: true };
          delete this.scanStates[id];
        },
      })
    );
  }

  private onScanState(id: string, state: ScanState): void {
    this.scanStates[id] = state;
    if (state.phase !== 'starting' && state.phase !== 'running') this.updateRunningClockSoon();
    switch (state.phase) {
      case 'completed':
        this.scanSubs.delete(id);
        this.rowMessages[id] = { text: 'Scan completed', alert: false };
        this.load();
        break;
      case 'failed':
        this.scanSubs.delete(id);
        this.rowMessages[id] = { text: state.message, alert: true };
        this.load();
        break;
      case 'timeout':
        this.scanSubs.delete(id);
        this.rowMessages[id] = { text: state.message, alert: false };
        break;
      case 'poll-error':
        this.scanSubs.delete(id);
        this.rowMessages[id] = { text: state.message, alert: true };
        break;
      case 'error':
        this.scanSubs.delete(id);
        delete this.scanStates[id];
        this.rowMessages[id] = { text: state.message, alert: true };
        if (state.status === 409 && state.message === ALREADY_RUNNING_MESSAGE) this.load();
        break;
      default:
        break;
    }
  }

  private hasUnwatchedRunning(items: Investigation[]): boolean {
    return items.some((i) => i.status === 'running' && !this.scanSubs.has(i._id));
  }

  /** Bounded refresh of the list while a row is running that no local poll watches. */
  private maybeStartListRefresh(): void {
    if (this.destroyed || this.listRefreshSub || !this.hasUnwatchedRunning(this.investigations)) return;
    const page = this.page;
    const limit = this.limit;
    this.listRefreshSub = pollUntil(
      () => this.investigationsService.list(page, limit),
      (res) => !this.hasUnwatchedRunning(Array.isArray(res?.items) ? res.items : []),
      {
        intervalMs: LIST_REFRESH_INTERVAL_MS,
        maxPolls: LIST_REFRESH_MAX_POLLS,
        maxConsecutiveErrors: LIST_REFRESH_MAX_ERRORS,
        scheduler: this.scheduler,
      }
    ).subscribe({
      next: (ev) => {
        if (ev.type === 'value' || ev.type === 'done') this.applyList(ev.value);
      },
      complete: () => {
        this.listRefreshSub = null;
      },
    });
  }

  private stopListRefresh(): void {
    this.listRefreshSub?.unsubscribe();
    this.listRefreshSub = null;
  }

  private applyList(res: InvestigationListResponse): void {
    this.investigations = Array.isArray(res?.items) ? res.items : [];
    this.total = typeof res?.total === 'number' ? res.total : 0;
    this.page = typeof res?.page === 'number' ? res.page : this.page;
    this.limit = typeof res?.limit === 'number' && res.limit > 0 ? res.limit : this.limit;
    // terminal local states are replaced by the server status once the list is fresh
    for (const inv of this.investigations) {
      const st = this.scanStates[inv._id];
      if (st && (st.phase === 'completed' || st.phase === 'failed') && inv.status !== 'running') delete this.scanStates[inv._id];
    }
    this.updateRunningClock();
    this.loadScores();
  }

  private updateRunningClockSoon(): void {
    // the watcher entry is removed right after this state is handled
    queueMicrotask(() => this.updateRunningClock());
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.total / this.limit));
  }

  load(): void {
    if (this.destroyed) return;
    this.stopListRefresh();
    this.loadingList = true;
    this.listError = '';
    this.investigationsService.list(this.page, this.limit).subscribe({
      next: (res) => {
        this.applyList(res);
        this.loadingList = false;
        this.maybeStartListRefresh();
      },
      error: (err: unknown) => {
        this.loadingList = false;
        this.listError = this.getErrorMessage(err, 'Failed to load investigations');
      },
    });
  }

  create(): void {
    this.errorMessage = '';
    if (this.createForm.invalid) {
      this.createForm.markAllAsTouched();
      return;
    }
    this.loadingCreate = true;
    const raw = this.createForm.getRawValue();
    this.investigationsService
      .create({
        label: raw.label.trim(),
        inputType: raw.inputType,
        inputValue: raw.inputValue.trim(),
        consent: true,
      })
      .subscribe({
        next: () => {
          this.loadingCreate = false;
          this.createForm.reset({ label: '', inputType: 'email', inputValue: '', consent: false });
          this.page = 1;
          this.load();
        },
        error: (err: unknown) => {
          this.loadingCreate = false;
          this.errorMessage = this.getErrorMessage(err, 'Failed to create investigation');
        },
      });
  }

  confirm(id: string): void {
    this.pendingDeleteId = id;
  }

  cancelConfirm(): void {
    this.pendingDeleteId = null;
  }

  remove(id: string): void {
    this.loadingDeleteId = id;
    this.errorMessage = '';
    this.investigationsService.delete(id).subscribe({
      next: () => {
        this.loadingDeleteId = null;
        this.pendingDeleteId = null;
        if (this.investigations.length === 1 && this.page > 1) {
          this.page -= 1;
        }
        this.load();
      },
      error: (err: unknown) => {
        this.loadingDeleteId = null;
        this.errorMessage = this.getErrorMessage(err, 'Failed to delete investigation');
      },
    });
  }

  prevPage(): void {
    if (this.page > 1) {
      this.page -= 1;
      this.load();
    }
  }

  nextPage(): void {
    if (this.page < this.totalPages) {
      this.page += 1;
      this.load();
    }
  }

  private getErrorMessage(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const msg = err.error?.message;
      if (typeof msg === 'string' && msg.trim()) return msg;
    }
    return fallback;
  }
}
