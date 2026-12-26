import { Component, DestroyRef, ElementRef, inject, signal, viewChildren, DOCUMENT, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import { AdminService } from '../../core/admin/admin.service';
import { AdminUser, AuditLogItem, SourceStatus, USER_ROLES, UserRole } from '../../core/admin/admin.models';
import { AUDIT_ACTIONS, MetaEntry, formatMeta, shortId } from '../../core/admin/audit.utils';
import { AuthService } from '../../core/auth/auth.service';
import { serverMessage, truncate } from '../../core/text.utils';
import { validDate } from '../../core/report/report.utils';

type TabId = 'users' | 'audit' | 'sources';

interface UserRow {
  id: string;
  email: string;
  role: string;
  createdAt: string | null;
  lastLoginAt: string | null;
  isSelf: boolean;
}

interface AuditRow {
  key: string;
  createdAt: string | null;
  action: string;
  user: string;
  ip: string;
  userAgent: string;
  userAgentFull: string;
  meta: MetaEntry[];
}

const SOURCE_LABELS: Record<string, string> = {
  spiderfoot: 'SpiderFoot',
  intelowl: 'IntelOwl',
  maigret: 'Maigret',
  hibp: 'Have I Been Pwned',
};

const totalPages = (total: unknown, limit: unknown): number => {
  const t = typeof total === 'number' && Number.isFinite(total) ? total : 0;
  const l = typeof limit === 'number' && limit > 0 ? limit : 20;
  return Math.max(1, Math.ceil(t / l));
};

@Component({
  selector: 'app-admin-page',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="card">
      <h1>Administration</h1>
      <div role="tablist" aria-label="Administration sections" class="tabs" (keydown)="onTabKey($event)">
        @for (t of tabs; track t) {
          <button
            #tabButton
            type="button"
            role="tab"
            [id]="'tab-' + t.id"
            [attr.aria-selected]="activeTab() === t.id"
            [attr.aria-controls]="'panel-' + t.id"
            [attr.tabindex]="activeTab() === t.id ? 0 : -1"
            [class.active]="activeTab() === t.id"
            (click)="selectTab(t.id)"
          >{{ t.label }}</button>
        }
      </div>
    </section>
    
    <!-- Users -->
    <section class="card" role="tabpanel" id="panel-users" aria-labelledby="tab-users" [hidden]="activeTab() !== 'users'">
      <h2>Users</h2>
      @if (usersLoading()) {
        <p class="muted" role="status" aria-live="polite">Loading users...</p>
      }
      @if (usersError()) {
        <div><p class="error" role="alert">{{ usersError() }}</p><button type="button" (click)="loadUsers()">Retry</button></div>
      }
      @if (roleError()) {
        <p class="error" role="alert" data-testid="role-error">{{ roleError() }}</p>
      }
      @if (roleMessage()) {
        <p class="muted" role="status" aria-live="polite">{{ roleMessage() }}</p>
      }
    
      @if (users().length > 0) {
        <div class="table-wrap">
          <table>
            <thead><tr><th>Email</th><th>Role</th><th>Created</th><th>Last login</th></tr></thead>
            <tbody>
              @for (u of users(); track trackId($index, u)) {
                <tr [attr.data-user-id]="u.id">
                  <td>{{ u.email }} @if (u.isSelf) {
                    <span class="muted">(you)</span>
                  }</td>
                  <td>
                    <label class="sr-only" [attr.for]="'role-' + u.id">Role for {{ u.email }}</label>
                    <select
                      [id]="'role-' + u.id"
                      class="role-select"
                      [disabled]="u.isSelf || saving()"
                      (change)="onRoleSelect(u, $event)"
                      >
                      @for (r of roles; track r) {
                        <option [value]="r" [selected]="r === shownRole(u)">{{ r }}</option>
                      }
                      @if (!isKnownRole(u.role)) {
                        <option [value]="u.role" selected disabled>{{ u.role }}</option>
                      }
                    </select>
                    @if (u.isSelf) {
                      <span class="muted small">You cannot change your own role.</span>
                    }
                    @if (pending()?.userId === u.id) {
                      <div class="confirm">
                        <span>Change role to <strong>{{ pending()!.role }}</strong>?</span>
                        <button type="button" class="confirm-btn" (click)="confirmRole()" [disabled]="saving()">Confirm</button>
                        <button type="button" class="cancel-btn" (click)="cancelRole()" [disabled]="saving()">Cancel</button>
                      </div>
                    }
                  </td>
                  <td>{{ u.createdAt ? (u.createdAt | date: 'medium') : 'n/a' }}</td>
                  <td>{{ u.lastLoginAt ? (u.lastLoginAt | date: 'medium') : 'n/a' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      <div class="actions pager">
        <button type="button" (click)="usersPrev()" [disabled]="usersPage() <= 1 || usersLoading()">Previous</button>
        <span class="muted">Page {{ usersPage() }} / {{ usersPages() }}</span>
        <button type="button" (click)="usersNext()" [disabled]="usersPage() >= usersPages() || usersLoading()">Next</button>
      </div>
    </section>
    
    <!-- Audit logs -->
    <section class="card" role="tabpanel" id="panel-audit" aria-labelledby="tab-audit" [hidden]="activeTab() !== 'audit'">
      <h2>Audit logs</h2>
      <label class="filter">Action
        <select (change)="onActionFilter($event)" class="action-filter">
          <option value="" [selected]="!actionFilter()">All actions</option>
          @for (a of actions; track a) {
            <option [value]="a" [selected]="a === actionFilter()">{{ a }}</option>
          }
        </select>
      </label>
      @if (auditLoading()) {
        <p class="muted" role="status" aria-live="polite">Loading audit logs...</p>
      }
      @if (auditError()) {
        <div><p class="error" role="alert">{{ auditError() }}</p><button type="button" (click)="loadAudit()">Retry</button></div>
      }
      @if (!auditLoading() && !auditError() && auditLoaded() && auditRows().length === 0) {
        <p class="muted">No audit entries.</p>
      }
      @if (auditRows().length > 0) {
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Action</th><th>User</th><th>IP</th><th>User agent</th><th>Details</th></tr></thead>
            <tbody>
              @for (a of auditRows(); track trackKey($index, a)) {
                <tr class="audit-row">
                  <td>{{ a.createdAt ? (a.createdAt | date: 'medium') : 'n/a' }}</td>
                  <td>{{ a.action }}</td>
                  <td><code>{{ a.user }}</code></td>
                  <td>{{ a.ip }}</td>
                  <td [attr.title]="a.userAgentFull">{{ a.userAgent }}</td>
                  <td>
                    @if (a.meta.length > 0) {
                      <ul class="meta">
                        @for (m of a.meta; track m) {
                          <li>{{ m.key }}: {{ m.value }}</li>
                        }
                      </ul>
                    }
                    @if (a.meta.length === 0) {
                      <span class="muted">none</span>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      <div class="actions pager">
        <button type="button" (click)="auditPrev()" [disabled]="auditPage() <= 1 || auditLoading()">Previous</button>
        <span class="muted">Page {{ auditPage() }} / {{ auditPages() }}</span>
        <button type="button" (click)="auditNext()" [disabled]="auditPage() >= auditPages() || auditLoading()">Next</button>
      </div>
    </section>
    
    <!-- Sources -->
    <section class="card" role="tabpanel" id="panel-sources" aria-labelledby="tab-sources" [hidden]="activeTab() !== 'sources'">
      <h2>Sources</h2>
      <p class="note">Secret values (API keys, URLs with credentials) are never shown here; only whether a provider is configured.</p>
      @if (sourcesLoading()) {
        <p class="muted" role="status" aria-live="polite">Loading sources...</p>
      }
      @if (sourcesError()) {
        <div><p class="error" role="alert">{{ sourcesError() }}</p><button type="button" (click)="loadSources()">Retry</button></div>
      }
      @if (sources().length > 0) {
        <ul class="sources">
          @for (s of sources(); track s) {
            <li class="source">
              <span class="source-name">{{ s.label }}</span>
              <span class="source-status" [class.yes]="s.configured" [class.no]="!s.configured">
                <span aria-hidden="true">{{ s.configured ? '✓' : '✕' }}</span>
                Configured: {{ s.configured ? 'yes' : 'no' }}
              </span>
            </li>
          }
        </ul>
      }
    </section>
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      h1, h2 { margin:0.25rem 0 0.75rem; }
      .tabs { display:flex; gap:0.25rem; border-bottom:1px solid var(--border); }
      .tabs [role="tab"] { border:1px solid var(--border); border-bottom:none; border-radius:4px 4px 0 0; }
      .tabs [role="tab"].active { font-weight:700; border-color:var(--primary); border-bottom:3px solid var(--primary); color:var(--primary); }
      .table-wrap { overflow-x:auto; }
      .role-select { width:auto; }
      .small { font-size:0.85rem; display:block; }
      .confirm { display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap; margin-top:0.4rem; }
      .pager { align-items:center; margin-top:0.75rem; }
      .filter { display:inline-grid; gap:0.25rem; margin-bottom:0.75rem; font-weight:600; }
      .meta { margin:0; padding-left:1rem; font-size:0.85rem; overflow-wrap:anywhere; }
      .sources { list-style:none; padding:0; display:grid; gap:0.5rem; }
      .source { display:flex; justify-content:space-between; gap:1rem; border:1px solid var(--border); border-radius:6px; padding:0.5rem 0.75rem; max-width:32rem; }
      .source-name { font-weight:600; }
      .note { background:var(--surface-2); border:1px solid var(--border); padding:0.4rem 0.6rem; border-radius:4px; }
      .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
    `,
  ],
})
export class AdminPage {
  private readonly admin = inject(AdminService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly tabButtons = viewChildren<ElementRef<HTMLButtonElement>>('tabButton');

  readonly tabs: Array<{ id: TabId; label: string }> = [
    { id: 'users', label: 'Users' },
    { id: 'audit', label: 'Audit logs' },
    { id: 'sources', label: 'Sources' },
  ];
  readonly roles = USER_ROLES;
  readonly actions = AUDIT_ACTIONS;
  readonly activeTab = signal<TabId>('users');

  readonly users = signal<UserRow[]>([]);
  readonly usersPage = signal(1);
  readonly usersPages = signal(1);
  readonly usersLoading = signal(false);
  readonly usersError = signal('');
  readonly pending = signal<{ userId: string; role: UserRole } | null>(null);
  readonly saving = signal(false);
  readonly roleError = signal('');
  readonly roleMessage = signal('');

  readonly auditRows = signal<AuditRow[]>([]);
  readonly auditPage = signal(1);
  readonly auditPages = signal(1);
  readonly auditLoading = signal(false);
  readonly auditLoaded = signal(false);
  readonly auditError = signal('');
  readonly actionFilter = signal<string | null>(null);

  readonly sources = signal<Array<SourceStatus & { label: string }>>([]);
  readonly sourcesLoading = signal(false);
  readonly sourcesLoaded = signal(false);
  readonly sourcesError = signal('');

  private readonly subs: Record<string, Subscription | undefined> = {};

  constructor() {
    this.loadUsers();
    this.destroyRef.onDestroy(() => Object.values(this.subs).forEach((s) => s?.unsubscribe()));
  }

  trackId = (_: number, u: UserRow) => u.id;
  trackKey = (_: number, a: AuditRow) => a.key;

  // ---- tabs ----
  selectTab(id: TabId): void {
    this.activeTab.set(id);
    if (id === 'audit' && !this.auditLoaded() && !this.auditLoading()) this.loadAudit();
    if (id === 'sources' && !this.sourcesLoaded() && !this.sourcesLoading()) this.loadSources();
  }

  onTabKey(event: KeyboardEvent): void {
    const ids = this.tabs.map((t) => t.id);
    const current = ids.indexOf(this.activeTab());
    let next = current;
    switch (event.key) {
      case 'ArrowRight': next = (current + 1) % ids.length; break;
      case 'ArrowLeft': next = (current - 1 + ids.length) % ids.length; break;
      case 'Home': next = 0; break;
      case 'End': next = ids.length - 1; break;
      default: return;
    }
    event.preventDefault();
    this.selectTab(ids[next]);
    this.tabButtons()[next]?.nativeElement.focus();
  }

  // ---- users ----
  isKnownRole(role: string): boolean {
    return (USER_ROLES as readonly string[]).includes(role);
  }

  shownRole(u: UserRow): string {
    const p = this.pending();
    return p && p.userId === u.id ? p.role : u.role;
  }

  onRoleSelect(u: UserRow, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.roleError.set('');
    this.roleMessage.set('');
    if (u.isSelf || !this.isKnownRole(value)) return;
    if (value === u.role) {
      this.pending.set(null);
      return;
    }
    this.pending.set({ userId: u.id, role: value as UserRole });
  }

  cancelRole(): void {
    const p = this.pending();
    this.pending.set(null);
    // put the select back on the stored role
    if (p) {
      const el = this.document.getElementById(`role-${p.userId}`) as HTMLSelectElement | null;
      const row = this.users().find((u) => u.id === p.userId);
      if (el && row) el.value = row.role;
    }
  }

  confirmRole(): void {
    const p = this.pending();
    if (!p || this.saving()) return;
    this.saving.set(true);
    this.roleError.set('');
    this.subs['role']?.unsubscribe();
    this.subs['role'] = this.admin.changeRole(p.userId, p.role).subscribe({
      next: () => {
        this.saving.set(false);
        this.pending.set(null);
        this.roleMessage.set('Role updated.');
        this.loadUsers();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.cancelRole();
        this.roleError.set(serverMessage(err));
      },
    });
  }

  loadUsers(): void {
    this.subs['users']?.unsubscribe();
    this.usersLoading.set(true);
    this.usersError.set('');
    const selfId = this.auth.currentUser()?.id ?? null;
    this.subs['users'] = this.admin.listUsers(this.usersPage()).subscribe({
      next: (res) => {
        const items = Array.isArray(res?.items) ? res.items : [];
        this.users.set(items.map((u: AdminUser) => ({
          id: typeof u?.id === 'string' ? u.id : '',
          email: truncate(u?.email, 120) || 'n/a',
          role: typeof u?.role === 'string' ? truncate(u.role, 30) : 'unknown',
          createdAt: validDate(u?.createdAt),
          lastLoginAt: validDate(u?.lastLoginAt),
          isSelf: !!selfId && u?.id === selfId,
        })));
        this.usersPages.set(totalPages(res?.total, res?.limit));
        this.usersLoading.set(false);
      },
      error: () => {
        this.usersLoading.set(false);
        this.usersError.set('Failed to load users');
      },
    });
  }

  usersPrev(): void {
    if (this.usersPage() > 1) { this.usersPage.update((p) => p - 1); this.pending.set(null); this.loadUsers(); }
  }

  usersNext(): void {
    if (this.usersPage() < this.usersPages()) { this.usersPage.update((p) => p + 1); this.pending.set(null); this.loadUsers(); }
  }

  // ---- audit ----
  onActionFilter(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.actionFilter.set((AUDIT_ACTIONS as readonly string[]).includes(value) ? value : null);
    this.auditPage.set(1);
    this.loadAudit();
  }

  loadAudit(): void {
    this.subs['audit']?.unsubscribe();
    this.auditLoading.set(true);
    this.auditError.set('');
    this.subs['audit'] = this.admin.listAuditLogs(this.auditPage(), this.actionFilter()).subscribe({
      next: (res) => {
        const items = Array.isArray(res?.items) ? res.items : [];
        this.auditRows.set(items.map((a: AuditLogItem, i) => ({
          key: typeof a?.id === 'string' && a.id ? a.id : `row-${i}`,
          createdAt: validDate(a?.createdAt),
          action: truncate(a?.action, 64) || 'n/a',
          user: shortId(a?.userId),
          ip: truncate(a?.ip, 45) || 'n/a',
          userAgent: truncate(a?.userAgent, 60) || 'n/a',
          userAgentFull: truncate(a?.userAgent, 300),
          meta: formatMeta(a?.meta),
        })));
        this.auditPages.set(totalPages(res?.total, res?.limit));
        this.auditLoading.set(false);
        this.auditLoaded.set(true);
      },
      error: (err: unknown) => {
        this.auditLoading.set(false);
        this.auditError.set(serverMessage(err) === 'Something went wrong' ? 'Failed to load audit logs' : serverMessage(err));
      },
    });
  }

  auditPrev(): void {
    if (this.auditPage() > 1) { this.auditPage.update((p) => p - 1); this.loadAudit(); }
  }

  auditNext(): void {
    if (this.auditPage() < this.auditPages()) { this.auditPage.update((p) => p + 1); this.loadAudit(); }
  }

  // ---- sources ----
  loadSources(): void {
    this.subs['sources']?.unsubscribe();
    this.sourcesLoading.set(true);
    this.sourcesError.set('');
    this.subs['sources'] = this.admin.getSources().subscribe({
      next: (res) => {
        const list = Array.isArray(res?.sources) ? res.sources : [];
        this.sources.set(list
          .filter((s) => s && typeof s.name === 'string' && SOURCE_LABELS[s.name])
          .map((s) => ({ name: s.name, configured: s.configured === true, label: SOURCE_LABELS[s.name] })));
        this.sourcesLoading.set(false);
        this.sourcesLoaded.set(true);
      },
      error: () => {
        this.sourcesLoading.set(false);
        this.sourcesError.set('Failed to load sources');
      },
    });
  }
}
