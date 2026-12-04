import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { CanActivateFn, Route, Router, UrlTree, provideRouter } from '@angular/router';
import { authGuard, guestGuard } from './auth.guard';
import { homeForRole, roleGuard } from './role.guard';
import { AuthService } from './auth.service';
import { routes } from '../../app.routes';

type GuardResult = boolean | string;

describe('auth guards', () => {
  let auth: AuthService;
  let router: Router;

  const ROLES = ['investigator', 'admin', 'viewer', 'analyst', 'something-else'];
  const findRoute = (path: string): Route => {
    const r = routes.find((x) => x.path === path);
    if (!r) throw new Error(`no route ${path}`);
    return r;
  };

  const runGuards = async (route: Route): Promise<GuardResult> => {
    for (const g of (route.canActivate ?? []) as CanActivateFn[]) {
      const res = await TestBed.runInInjectionContext(() => g({ data: route.data ?? {} } as any, {} as any));
      if (res instanceof UrlTree) return router.serializeUrl(res);
      if (res !== true) return false;
    }
    return true;
  };

  const loginAs = (role: string | undefined) => {
    (auth as any).accessToken.set('token');
    (auth as any).user.set({ id: '1', email: 'u@example.com', role });
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    (auth as any).restored.set(true);
  });

  it('authGuard redirects to /auth when logged out', async () => {
    auth.clearSession();
    const result = await TestBed.runInInjectionContext(() => authGuard({} as any, {} as any));
    expect(result instanceof UrlTree).toBeTrue();
    expect(router.serializeUrl(result as UrlTree)).toBe('/auth');
  });

  it('homeForRole maps investigator, admin and everything else', () => {
    expect(homeForRole('investigator')).toBe('/investigation');
    expect(homeForRole('admin')).toBe('/admin');
    expect(homeForRole('viewer')).toBe('/no-access');
    expect(homeForRole('analyst')).toBe('/no-access');
    expect(homeForRole(undefined)).toBe('/no-access');
    expect(homeForRole(null)).toBe('/no-access');
  });

  const expected: Record<string, Record<string, GuardResult>> = {
    investigator: { investigation: true, 'graph/:id': true, 'timeline/:id': true, 'report/:id': true, admin: '/investigation', 'no-access': true, auth: '/investigation' },
    admin: { investigation: '/admin', 'graph/:id': '/admin', 'timeline/:id': '/admin', 'report/:id': '/admin', admin: true, 'no-access': true, auth: '/admin' },
    viewer: { investigation: '/no-access', 'graph/:id': '/no-access', 'timeline/:id': '/no-access', 'report/:id': '/no-access', admin: '/no-access', 'no-access': true, auth: '/no-access' },
    analyst: { investigation: '/no-access', 'graph/:id': '/no-access', 'timeline/:id': '/no-access', 'report/:id': '/no-access', admin: '/no-access', 'no-access': true, auth: '/no-access' },
    'something-else': { investigation: '/no-access', 'graph/:id': '/no-access', 'timeline/:id': '/no-access', 'report/:id': '/no-access', admin: '/no-access', 'no-access': true, auth: '/no-access' },
  };

  for (const role of ROLES) {
    for (const path of Object.keys(expected[role])) {
      it(`role ${role} on /${path} gives ${String(expected[role][path])}`, async () => {
        loginAs(role);
        expect(await runGuards(findRoute(path))).toEqual(expected[role][path]);
      });
    }
  }

  it('a logged-in user is never redirected to /auth, by any route, any role', async () => {
    for (const role of [...ROLES, undefined as unknown as string]) {
      loginAs(role);
      for (const route of routes.filter((r) => r.canActivate)) {
        expect(await runGuards(route)).not.toBe('/auth');
      }
    }
  });

  it('logged out: every protected route goes to /auth and /auth itself is allowed', async () => {
    auth.clearSession();
    for (const route of routes.filter((r) => r.canActivate && r.path !== 'auth')) {
      expect(await runGuards(route)).toBe('/auth');
    }
    expect(await runGuards(findRoute('auth'))).toBeTrue();
  });

  it('no redirect loops: following redirects always ends on an allowed route within 2 hops', async () => {
    for (const role of [...ROLES, undefined as unknown as string]) {
      loginAs(role);
      for (const start of routes.filter((r) => r.canActivate)) {
        let result = await runGuards(start);
        let hops = 0;
        while (typeof result === 'string') {
          hops++;
          expect(hops).toBeLessThanOrEqual(2);
          if (hops > 2) break;
          result = await runGuards(findRoute(result.slice(1)));
        }
        expect(result).toBeTrue();
      }
    }
  });

  it('logout clears the in-memory state', async () => {
    loginAs('investigator');
    auth.clearSession();
    expect(auth.getAccessToken()).toBeNull();
    expect(auth.currentUser()).toBeNull();
    expect(auth.isAuthenticated()).toBeFalse();
  });

  it('guestGuard alone allows logged-out users', async () => {
    auth.clearSession();
    const result = await TestBed.runInInjectionContext(() => guestGuard({} as any, {} as any));
    expect(result).toBeTrue();
  });
});
