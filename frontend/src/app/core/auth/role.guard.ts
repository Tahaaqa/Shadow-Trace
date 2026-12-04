import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export type HomePath = '/investigation' | '/admin' | '/no-access';

/**
 * Landing page for a logged-in user. Every target is reachable by that role,
 * so redirecting here can never loop.
 */
export const homeForRole = (role: unknown): HomePath => {
  if (role === 'investigator') return '/investigation';
  if (role === 'admin') return '/admin';
  return '/no-access';
};

export const roleGuard: CanActivateFn = async (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.isRestored()) {
    await auth.restoreSession();
  }
  if (!auth.isAuthenticated()) {
    return router.createUrlTree(['/auth']);
  }

  const allowed = route.data?.['roles'] as string[] | undefined;
  const role = auth.currentUser()?.role;
  if (Array.isArray(allowed) && typeof role === 'string' && allowed.includes(role)) {
    return true;
  }
  return router.createUrlTree([homeForRole(role)]);
};
