import { Component, DestroyRef, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { TimelineService } from '../../core/timeline/timeline.service';
import { ChangeSummary, EventDescription, TimelineEvent, TimelineOrder, TimelineResponse } from '../../core/timeline/timeline.models';
import { describeEvent, latestChangeSummary } from '../../core/timeline/timeline.utils';
import { formatNumber, isObjectId } from '../../core/text.utils';

export const TIMELINE_PAGE_LIMIT = 50;
export const SUMMARY_LIMIT = 100;

interface EventRow {
  id: string;
  createdAt: string | null;
  d: EventDescription;
}

@Component({
  selector: 'app-timeline-page',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <section class="card">
      <div class="topbar">
        <div><span class="eyebrow">Case log</span><h1>Timeline</h1></div>
        @if (validId()) {
          <nav class="actions" aria-label="Investigation pages">
            <a [routerLink]="['/graph', id()]">Graph</a>
            <a [routerLink]="['/report', id()]">Report</a>
            <a routerLink="/investigation">Back to investigations</a>
          </nav>
        }
      </div>
    
      @if (notFound()) {
        <p class="error" role="alert">Investigation not found. <a routerLink="/investigation">Back to investigations</a></p>
      }
    </section>
    
    @if (!notFound()) {
      <section class="card summary" aria-labelledby="summary-title">
        <h2 id="summary-title">What changed since the last scan</h2>
        @if (summaryLoading()) {
          <p class="muted" role="status" aria-live="polite">Loading summary...</p>
        }
        @if (summaryError()) {
          <div>
            <p class="error" role="alert">{{ summaryError() }}</p>
            <button type="button" (click)="loadSummary()">Retry</button>
          </div>
        }
        @if (!summaryLoading() && !summaryError()) {
          @if (!summary()) {
            <p class="muted">No completed scan yet.</p>
          }
          @if (summary(); as s) {
            @if (s.endedAt) {
              <p class="muted">Scan finished {{ s.endedAt | date: 'medium' }}</p>
            }
            <ul class="counts">
              <li><span aria-hidden="true">＋</span> New entities: <strong>{{ s.counts.newEntities }}</strong></li>
              <li><span aria-hidden="true">↔</span> New relationships: <strong>{{ s.counts.newRelationships }}</strong></li>
              <li><span aria-hidden="true">⚠</span> New breach findings: <strong>{{ s.counts.newBreaches }}</strong></li>
              <li><span aria-hidden="true">－</span> Removed findings: <strong>{{ s.counts.removedFindings }}</strong></li>
              <li>
                <span aria-hidden="true">◆</span> Score:
                @if (s.scoreChange; as sc) {
                  <strong>{{ num(sc.from) }} → {{ num(sc.to) }}</strong>
                } @else {
                  <strong>no change</strong>
                }
              </li>
            </ul>
            @if (s.partial) {
              <p class="notice">Summary based on the most recent 100 events</p>
            }
          }
        }
      </section>
      <section class="card" aria-labelledby="events-title">
        <div class="topbar">
          <h2 id="events-title">Events</h2>
          <button type="button" (click)="toggleOrder()" [disabled]="loading()">
            Order: {{ order() === 'desc' ? 'newest first' : 'oldest first' }}
          </button>
        </div>
        @if (loading()) {
          <p class="visually-hidden" role="status" aria-live="polite">Loading events...</p>
          <ol class="events" aria-hidden="true">
            @for (i of [1, 2, 3]; track i) {
              <li class="event"><span class="icon skeleton"></span><div class="body"><span class="skeleton sk-line"></span><span class="skeleton sk-line short"></span></div></li>
            }
          </ol>
        }
        @if (error()) {
          <div>
            <p class="error" role="alert">{{ error() }}</p>
            <button type="button" (click)="load()">Retry</button>
          </div>
        }
        @if (!loading() && !error() && total() === 0) {
          <p class="muted empty">
            No events yet. Run a scan from the <a routerLink="/investigation">dashboard</a>.
          </p>
        }
        @if (!loading() && !error() && rows().length > 0) {
          <ol class="events">
            @for (r of rows(); track trackRow($index, r)) {
              <li class="event">
                <span class="icon" aria-hidden="true">{{ r.d.icon }}</span>
                <div class="body">
                  <div class="line">
                    <strong class="label">{{ r.d.label }}</strong>
                    @if (r.createdAt) {
                      <time class="muted" [attr.datetime]="r.createdAt">{{ r.createdAt | date: 'medium' }}</time>
                    }
                  </div>
                  @if (r.d.detail) {
                    <div class="detail">{{ r.d.detail }}</div>
                  }
                  <div class="links">
                    @if (r.d.reportFragment) {
                      <a [routerLink]="['/report', id()]" [fragment]="r.d.reportFragment">View finding in report</a>
                    }
                    @if (r.d.graphRelated) {
                      <a [routerLink]="['/graph', id()]">Open graph</a>
                    }
                  </div>
                </div>
              </li>
            }
          </ol>
        }
        @if (total() > 0) {
          <div class="actions pager">
            <button type="button" (click)="prev()" [disabled]="page() <= 1 || loading()">Previous</button>
            <span class="muted">Page {{ page() }} / {{ totalPages() }}</span>
            <button type="button" (click)="next()" [disabled]="page() >= totalPages() || loading()">Next</button>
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
      .topbar a { margin-right:var(--sp-2); }
      .counts { list-style:none; padding:0; margin:var(--sp-2) 0; display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:var(--sp-2); }
      .counts li { background:var(--surface-2); border:1px solid var(--border); border-left:4px solid var(--thread); border-radius:var(--radius-sm); padding:var(--sp-2) var(--sp-3); }
      .counts strong { font-family:var(--font-display); font-size:var(--fs-lg); }
      .notice { background:var(--surface-2); border:1px solid var(--warning); padding:var(--sp-2) var(--sp-3); border-radius:var(--radius-sm); }
      /* vertical rail with an icon per event */
      .events { list-style:none; padding:0; margin:var(--sp-3) 0; position:relative; }
      /* the red thread running through every event */
      .events::before { content:""; position:absolute; left:calc(1rem - 1px); top:0.5rem; bottom:0.5rem; width:2px; background:repeating-linear-gradient(to bottom, var(--thread) 0 8px, transparent 8px 12px); opacity:0.8; }
      .event { display:flex; gap:var(--sp-3); padding:var(--sp-2) 0; position:relative; }
      .icon { flex:none; width:2rem; height:2rem; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; background:var(--surface); border:3px double var(--thread); color:var(--text); font-size:0.95rem; position:relative; z-index:1; box-shadow:0 2px 4px rgb(0 0 0 / 0.3); transition:transform var(--dur) ease; }
      .event:hover .icon { transform:scale(1.12) rotate(-8deg); }
      .icon.skeleton { border-color:transparent; }
      /* index card */
      .body { flex:1; min-width:0; background-color:var(--surface-2); background-image:linear-gradient(to bottom, transparent 1.6rem, var(--thread) 1.6rem, var(--thread) calc(1.6rem + 1px), transparent calc(1.6rem + 1px)); background-repeat:no-repeat; border:1px solid var(--border); border-radius:var(--radius-sm); padding:var(--sp-2) var(--sp-3); box-shadow:var(--shadow-1); transition:transform var(--dur) ease, box-shadow var(--dur) ease; }
      .event:hover .body { transform:translateX(3px); box-shadow:var(--shadow-2); }
      .label { font-family:var(--font-display); }
      .line { display:flex; gap:var(--sp-3); flex-wrap:wrap; align-items:baseline; justify-content:space-between; }
      .line time { font-size:var(--fs-sm); }
      .detail { overflow-wrap:anywhere; color:var(--text-muted); font-size:var(--fs-sm); }
      .links { display:flex; gap:var(--sp-3); font-size:var(--fs-sm); }
      .links:empty { display:none; }
      .pager { align-items:center; margin-top:var(--sp-3); }
      .sk-line { display:block; height:0.9rem; width:70%; margin:0.2rem 0; }
      .sk-line.short { width:40%; }
    `,
  ],
})
export class TimelinePage {
  private readonly route = inject(ActivatedRoute);
  private readonly timeline = inject(TimelineService);
  private readonly destroyRef = inject(DestroyRef);

  readonly id = signal('');
  readonly validId = signal(false);
  readonly notFound = signal(false);

  readonly loading = signal(false);
  readonly error = signal('');
  readonly rows = signal<EventRow[]>([]);
  readonly page = signal(1);
  readonly total = signal(0);
  readonly order = signal<TimelineOrder>('desc');

  readonly summaryLoading = signal(false);
  readonly summaryError = signal('');
  readonly summary = signal<ChangeSummary | null>(null);

  private listSub?: Subscription;
  private summarySub?: Subscription;

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('id') ?? '';
      this.id.set(id);
      this.page.set(1);
      if (!isObjectId(id)) {
        this.validId.set(false);
        this.notFound.set(true);
        return;
      }
      this.validId.set(true);
      this.notFound.set(false);
      this.loadSummary();
      this.load();
    });
    this.destroyRef.onDestroy(() => {
      this.listSub?.unsubscribe();
      this.summarySub?.unsubscribe();
    });
  }

  totalPages(): number {
    return Math.max(1, Math.ceil(this.total() / TIMELINE_PAGE_LIMIT));
  }

  num(v: unknown): string {
    return formatNumber(v);
  }

  trackRow = (_: number, r: EventRow) => r.id;

  load(): void {
    if (!this.validId()) return;
    this.listSub?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.listSub = this.timeline
      .list(this.id(), { page: this.page(), limit: TIMELINE_PAGE_LIMIT, order: this.order() })
      .subscribe({
        next: (res) => {
          const items = this.items(res);
          this.rows.set(items.map((e, i) => this.toRow(e, i)));
          this.total.set(typeof res?.total === 'number' && Number.isFinite(res.total) ? res.total : items.length);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.loading.set(false);
          this.rows.set([]);
          if (err instanceof HttpErrorResponse && err.status === 404) {
            this.notFound.set(true);
            return;
          }
          this.error.set('Failed to load the timeline');
        },
      });
  }

  /** Its own request: the latest 100 events, newest first. */
  loadSummary(): void {
    if (!this.validId()) return;
    this.summarySub?.unsubscribe();
    this.summaryLoading.set(true);
    this.summaryError.set('');
    this.summarySub = this.timeline.list(this.id(), { page: 1, limit: SUMMARY_LIMIT, order: 'desc' }).subscribe({
      next: (res) => {
        this.summary.set(latestChangeSummary(this.items(res)));
        this.summaryLoading.set(false);
      },
      error: (err: unknown) => {
        this.summaryLoading.set(false);
        if (err instanceof HttpErrorResponse && err.status === 404) {
          this.notFound.set(true);
          return;
        }
        this.summaryError.set('Failed to load the summary');
      },
    });
  }

  toggleOrder(): void {
    this.order.set(this.order() === 'desc' ? 'asc' : 'desc');
    this.page.set(1);
    this.load();
  }

  prev(): void {
    if (this.page() > 1) {
      this.page.update((p) => p - 1);
      this.load();
    }
  }

  next(): void {
    if (this.page() < this.totalPages()) {
      this.page.update((p) => p + 1);
      this.load();
    }
  }

  private items(res: TimelineResponse | null | undefined): TimelineEvent[] {
    return Array.isArray(res?.items) ? res!.items : [];
  }

  private toRow(e: TimelineEvent, i: number): EventRow {
    const createdAt = typeof e?.createdAt === 'string' && Number.isFinite(Date.parse(e.createdAt)) ? e.createdAt : null;
    return { id: typeof e?.id === 'string' ? e.id : `row-${i}`, createdAt, d: describeEvent(e) };
  }
}
