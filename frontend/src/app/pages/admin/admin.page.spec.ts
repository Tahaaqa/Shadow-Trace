import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { AdminPage } from './admin.page';
import { AdminService } from '../../core/admin/admin.service';
import { AuthService } from '../../core/auth/auth.service';
import { AdminUser, AuditLogItem } from '../../core/admin/admin.models';
import { AUDIT_ACTIONS } from '../../core/admin/audit.utils';

const SELF = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const users: AdminUser[] = [
  { id: SELF, email: 'admin@example.com', role: 'admin', createdAt: '2026-01-01T00:00:00Z', lastLoginAt: '2026-01-02T00:00:00Z' },
  { id: OTHER, email: 'inv@example.com', role: 'investigator', createdAt: '2026-01-01T00:00:00Z', lastLoginAt: null },
];
const auditItems: AuditLogItem[] = [
  {
    id: 'c1', action: 'ROLE_CHANGED', userId: SELF, ip: '127.0.0.1', userAgent: 'U'.repeat(300),
    meta: { targetUserId: OTHER, from: 'investigator', to: '<script>alert(1)</script>', nested: { x: 1 } },
    createdAt: '2026-01-03T00:00:00Z',
  },
  { id: 'c2', action: 'LOGOUT', userId: null, ip: '1.1.1.1', userAgent: 'ua', meta: 'not an object', createdAt: 'garbage' },
];

describe('AdminPage', () => {
  let admin: jasmine.SpyObj<AdminService>;

  const setup = () => {
    admin = jasmine.createSpyObj<AdminService>('AdminService', ['listUsers', 'changeRole', 'listAuditLogs', 'getSources']);
    admin.listUsers.and.returnValue(of({ items: users, page: 1, limit: 20, total: 2 }));
    admin.listAuditLogs.and.returnValue(of({ items: auditItems, page: 1, limit: 20, total: 2 }));
    admin.getSources.and.returnValue(of({ sources: [
      { name: 'spiderfoot', configured: false }, { name: 'intelowl', configured: true },
      { name: 'maigret', configured: false }, { name: 'hibp', configured: false },
    ] }));
    TestBed.configureTestingModule({
      imports: [AdminPage],
      providers: [
        { provide: AdminService, useValue: admin },
        { provide: AuthService, useValue: { currentUser: () => ({ id: SELF, email: 'admin@example.com', role: 'admin' }) } },
      ],
    });
    const fixture: ComponentFixture<AdminPage> = TestBed.createComponent(AdminPage);
    fixture.detectChanges();
    return fixture;
  };
  const el = (f: ComponentFixture<AdminPage>) => f.nativeElement as HTMLElement;
  const select = (f: ComponentFixture<AdminPage>, id: string) => el(f).querySelector(`#role-${id}`) as HTMLSelectElement;
  const choose = (f: ComponentFixture<AdminPage>, id: string, value: string) => {
    const s = select(f, id);
    s.value = value;
    s.dispatchEvent(new Event('change'));
    f.detectChanges();
  };
  const button = (f: ComponentFixture<AdminPage>, cls: string) => el(f).querySelector(`button.${cls}`) as HTMLButtonElement | null;

  it('requests users with limit 20 via the service and disables the select on the own row only', () => {
    const f = setup();
    expect(admin.listUsers).toHaveBeenCalledWith(1);
    expect(select(f, SELF).disabled).toBeTrue();
    expect(select(f, OTHER).disabled).toBeFalse();
    expect(el(f).textContent).toContain('You cannot change your own role.');
  });

  it('the confirm flow calls the API only after Confirm, then reloads the page of users', () => {
    const f = setup();
    admin.changeRole.and.returnValue(of({ id: OTHER, email: 'inv@example.com', role: 'analyst' }));
    choose(f, OTHER, 'analyst');
    expect(admin.changeRole).not.toHaveBeenCalled();
    expect(button(f, 'confirm-btn')).not.toBeNull();
    const listCalls = admin.listUsers.calls.count();
    button(f, 'confirm-btn')!.click();
    f.detectChanges();
    expect(admin.changeRole).toHaveBeenCalledOnceWith(OTHER, 'analyst');
    expect(admin.listUsers.calls.count()).toBe(listCalls + 1);
    expect(button(f, 'confirm-btn')).toBeNull();
  });

  it('Cancel never calls the API and restores the select', () => {
    const f = setup();
    choose(f, OTHER, 'viewer');
    button(f, 'cancel-btn')!.click();
    f.detectChanges();
    expect(admin.changeRole).not.toHaveBeenCalled();
    expect(select(f, OTHER).value).toBe('investigator');
    expect(button(f, 'confirm-btn')).toBeNull();
  });

  it('shows the server message for "last admin" and "own role" errors', () => {
    const f = setup();
    for (const message of ['Cannot demote the last remaining admin', 'Cannot change your own role']) {
      admin.changeRole.and.returnValue(throwError(() => new HttpErrorResponse({ status: 400, error: { message } })));
      choose(f, OTHER, 'viewer');
      button(f, 'confirm-btn')!.click();
      f.detectChanges();
      const alert = el(f).querySelector('[data-testid="role-error"]') as HTMLElement;
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent!.trim()).toBe(message);
    }
  });

  it('tabs: role=tablist/tab, arrow keys, Home and End move focus and selection', () => {
    const f = setup();
    const tablist = el(f).querySelector('[role="tablist"]') as HTMLElement;
    const tabs = Array.from(el(f).querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs.length).toBe(3);
    expect(tabs.map((t) => t.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].getAttribute('tabindex')).toBe('-1');

    const key = (k: string) => {
      tablist.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      f.detectChanges();
    };
    key('ArrowRight');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(tabs[1]);
    expect((el(f).querySelector('#panel-audit') as HTMLElement).hidden).toBeFalse();
    expect((el(f).querySelector('#panel-users') as HTMLElement).hidden).toBeTrue();
    key('End');
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    key('ArrowRight');
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    key('ArrowLeft');
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    key('Home');
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('audit tab: real action names in the filter, shortened user id, truncated agent, whitelisted meta as text', () => {
    const f = setup();
    (el(f).querySelector('#tab-audit') as HTMLButtonElement).click();
    f.detectChanges();
    expect(admin.listAuditLogs).toHaveBeenCalledWith(1, null);
    const options = Array.from(el(f).querySelectorAll('.action-filter option')).map((o) => (o as HTMLOptionElement).value).filter(Boolean);
    expect(options).toEqual([...AUDIT_ACTIONS]);

    const rows = el(f).querySelectorAll('.audit-row');
    expect(rows.length).toBe(2);
    const first = rows[0] as HTMLElement;
    expect(first.textContent).toContain('aaaaaa…aaaa');
    expect(first.textContent).not.toContain('U'.repeat(61));
    expect(first.textContent).toContain('to: <script>alert(1)</script>');
    expect(first.querySelector('script')).toBeNull();
    expect(first.textContent).not.toContain('nested');
    expect(first.textContent).not.toContain('{');
    expect((rows[1] as HTMLElement).textContent).toContain('none');
    expect((rows[1] as HTMLElement).textContent).toContain('n/a');

    const filter = el(f).querySelector('.action-filter') as HTMLSelectElement;
    filter.value = 'LOGOUT';
    filter.dispatchEvent(new Event('change'));
    expect(admin.listAuditLogs).toHaveBeenCalledWith(1, 'LOGOUT');
  });

  it('sources tab: four providers with configured yes/no as text and the secrets note', () => {
    const f = setup();
    (el(f).querySelector('#tab-sources') as HTMLButtonElement).click();
    f.detectChanges();
    const items = Array.from(el(f).querySelectorAll('.source')).map((s) => s.textContent!.replace(/\s+/g, ' ').trim());
    expect(items.length).toBe(4);
    expect(items[1]).toContain('IntelOwl');
    expect(items[1]).toContain('Configured: yes');
    expect(items[0]).toContain('Configured: no');
    expect(el(f).textContent).toContain('Secret values');
  });
});
