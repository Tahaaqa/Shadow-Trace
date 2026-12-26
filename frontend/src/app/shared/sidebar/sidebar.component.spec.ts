import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from '../../core/auth/auth.service';
import { SidebarComponent, investigationIdFromUrl, menuForRole } from './sidebar.component';

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const labels = (role: string | undefined, id: string | null = null) =>
  menuForRole(role, id).flatMap((s) => s.items.map((i) => `${i.label}:${i.link.join('/')}`));

describe('sidebar role menus', () => {
  it('investigator: investigations, plus graph/timeline/report for the current investigation', () => {
    expect(labels('investigator')).toEqual(['Investigations:/investigation']);
    expect(labels('investigator', ID)).toEqual([
      'Investigations:/investigation',
      `Graph:/graph/${ID}`,
      `Timeline:/timeline/${ID}`,
      `Report:/report/${ID}`,
    ]);
    expect(labels('investigator', 'not-an-id')).toEqual(['Investigations:/investigation']);
  });

  it('admin: administration only, never investigation pages', () => {
    expect(labels('admin', ID)).toEqual(['Users, audit & sources:/admin']);
  });

  it('any other role: only the no-access page', () => {
    for (const r of ['viewer', 'analyst', '', undefined]) expect(labels(r, ID)).toEqual(['No access:/no-access']);
  });

  it('investigationIdFromUrl reads only /graph, /timeline and /report ids', () => {
    expect(investigationIdFromUrl(`/graph/${ID}`)).toBe(ID);
    expect(investigationIdFromUrl(`/report/${ID}#finding-x`)).toBe(ID);
    expect(investigationIdFromUrl(`/timeline/${ID}?x=1`)).toBe(ID);
    expect(investigationIdFromUrl('/investigation')).toBeNull();
    expect(investigationIdFromUrl('/graph/javascript:alert(1)')).toBeNull();
  });

  const render = (role: string) => {
    TestBed.configureTestingModule({
      imports: [SidebarComponent],
      providers: [provideRouter([]), provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    const auth = TestBed.inject(AuthService);
    (auth as any).accessToken.set('token');
    (auth as any).user.set({ id: '1', email: 'u@example.com', role });
    const f = TestBed.createComponent(SidebarComponent);
    f.detectChanges();
    return Array.from(f.nativeElement.querySelectorAll('a') as NodeListOf<HTMLAnchorElement>).map((a) => ({
      text: a.textContent!.trim(),
      href: a.getAttribute('href'),
      icon: !!a.querySelector('svg[aria-hidden="true"]'),
    }));
  };

  it('renders the investigator menu with icons and text labels', () => {
    expect(render('investigator')).toEqual([{ text: 'Investigations', href: '/investigation', icon: true }]);
  });

  it('renders the admin menu', () => {
    expect(render('admin')).toEqual([{ text: 'Users, audit & sources', href: '/admin', icon: true }]);
  });
});
