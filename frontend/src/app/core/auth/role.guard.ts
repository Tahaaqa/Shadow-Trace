import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export const roleGuard: CanActivateFn = async (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.isRestored()) {
    await auth.restoreSession();
  }
  if (!auth.isAuthenticated()) {
    return router.createUrlTree(['/auth']);
  }

  const allowed = route.data['roles'] as string[] | undefined;
  const role = auth.currentUser()?.role;
  if (!allowed || !role || !allowed.includes(role)) {
    return router.createUrlTree(['/investigation']);
  }
  return true;
};
