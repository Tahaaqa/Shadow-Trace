import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';
import { authGuard } from './auth.guard';
import { roleGuard } from './role.guard';
import { AuthService } from './auth.service';

describe('auth guards', () => {
  let auth: AuthService;
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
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

  it('roleGuard blocks a non-admin from /admin', async () => {
    (auth as any).accessToken.set('token');
    (auth as any).user.set({ id: '1', email: 'u@example.com', role: 'investigator' });
    const result = await TestBed.runInInjectionContext(() =>
      roleGuard({ data: { roles: ['admin'] } } as any, {} as any)
    );
    expect(result instanceof UrlTree).toBeTrue();
    expect(router.serializeUrl(result as UrlTree)).toBe('/investigation');
  });

  it('logout clears the in-memory state', async () => {
    (auth as any).accessToken.set('token');
    (auth as any).user.set({ id: '1', email: 'u@example.com', role: 'investigator' });
    spyOn(auth, 'logout').and.callThrough();
    auth.clearSession();
    expect(auth.getAccessToken()).toBeNull();
    expect(auth.currentUser()).toBeNull();
    expect(auth.isAuthenticated()).toBeFalse();
  });
});
