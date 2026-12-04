import { Component, OnDestroy, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { InvestigationService } from '../../core/investigations/investigation.service';
import { Investigation, InvestigationListResponse } from '../../core/investigations/investigation.models';
import { ScanService } from '../../core/scans/scan.service';
import { ALREADY_RUNNING_MESSAGE, ScanState } from '../../core/scans/scan.models';
import { POLL_SCHEDULER, pollUntil } from '../../core/scans/scan.poller';
import { truncate } from '../../core/text.utils';

export const LIST_REFRESH_INTERVAL_MS = 2000;
export const LIST_REFRESH_MAX_POLLS = 60;
export const LIST_REFRESH_MAX_ERRORS = 3;

const KNOWN_STATUSES = ['created', 'running', 'completed', 'failed'];

@Component({
  selector: 'app-investigation-page',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink],
  template: `
    <section class="card">
      <h1>Investigations</h1>
      <p class="muted">Create and manage your investigations.</p>
    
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
          <span>I confirm I own this target or am authorized to assess it</span>
        </label>
    
        @if (errorMessage) {
          <div class="error" role="alert">{{ errorMessage }}</div>
        }
        <div class="actions">
          <button type="submit" [disabled]="loadingCreate || createForm.invalid || !createForm.controls.consent.value">New investigation</button>
        </div>
      </form>
    </section>
    
    <section class="card">
      <h2>Your investigations</h2>
      @if (listError) {
        <div class="error" role="alert">{{ listError }}</div>
      }
      @if (loadingList) {
        <p class="muted" role="status" aria-live="polite">Loading investigations...</p>
      }
      @if (!loadingList && investigations.length === 0) {
        <p class="muted">No investigations found.</p>
      }
    
      @if (investigations.length > 0) {
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Type</th>
                <th>Status</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              @for (inv of investigations; track inv) {
                <tr>
                  <td>{{ inv.label }}</td>
                  <td>{{ inv.inputType }}</td>
                  <td>
                    <span [class]="'badge badge-' + badgeClass(inv)" role="status" aria-live="polite" [attr.data-testid]="'status-' + inv._id">
                      @if (displayStatus(inv) === 'running') {
                        <span class="spinner" role="img" aria-label="Scan in progress"></span>
                      }
                      <span class="badge-icon" aria-hidden="true">{{ statusIcon(inv) }}</span>
                      <span class="badge-text">{{ displayStatus(inv) }}</span>
                    </span>
                    @if (rowMessages[inv._id]; as m) {
                      <div [attr.role]="m.alert ? 'alert' : 'status'" [attr.aria-live]="m.alert ? null : 'polite'" [class.error]="m.alert" [class.muted]="!m.alert" class="row-msg">{{ m.text }}</div>
                    }
                  </td>
                  <td>{{ inv.createdAt | date:'medium' }}</td>
                  <td>
                    @if (pendingDeleteId !== inv._id) {
                      <div class="actions">
                        <button type="button" class="run-scan" (click)="runScan(inv)" [disabled]="runDisabled(inv)" [attr.data-testid]="'run-' + inv._id">Run scan</button>
                        <a [routerLink]="['/graph', inv._id]">Open graph</a>
                        <a [routerLink]="['/timeline', inv._id]">Timeline</a>
                        <a [routerLink]="['/report', inv._id]">Report</a>
                        <button type="button" (click)="confirm(inv._id)" [disabled]="loadingDeleteId === inv._id">Delete</button>
                      </div>
                    } @else {
                      <div class="actions">
                        <button type="button" (click)="remove(inv._id)" [disabled]="loadingDeleteId === inv._id">Confirm delete</button>
                        <button type="button" (click)="cancelConfirm()" [disabled]="loadingDeleteId === inv._id">Cancel</button>
                      </div>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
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
      .create-form { display:grid; gap:0.75rem; margin-top:1rem; }
      .consent { display:flex; gap:0.5rem; align-items:flex-start; font-weight:500; }
      .consent input { width:auto; margin-top:0.2rem; }
      .table-wrap { overflow-x:auto; }
      .pager { margin-top: 1rem; align-items:center; }
      h2 { margin-top: 0; }
      .badge { display:inline-flex; align-items:center; gap:0.3rem; padding:0.1rem 0.5rem; border:1px solid #94a3b8; border-radius:999px; font-size:0.85rem; white-space:nowrap; }
      .badge-running { border-color:#2563eb; }
      .badge-completed { border-color:#15803d; }
      .badge-failed { border-color:#b91c1c; }
      .spinner { width:0.8rem; height:0.8rem; border:2px solid #93c5fd; border-top-color:#1d4ed8; border-radius:50%; display:inline-block; animation:spin 0.9s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 3s; } }
      .row-msg { font-size:0.85rem; margin:0.25rem 0 0; max-width:22rem; }
    `,
  ],
})
export class InvestigationPage implements OnInit, OnDestroy {
  private readonly scanService = inject(ScanService);
  private readonly scheduler = inject(POLL_SCHEDULER);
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
