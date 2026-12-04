import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { homeForRole } from './role.guard';

const waitForRestore = async (auth: AuthService): Promise<void> => {
  if (auth.isRestored()) return;
  await auth.restoreSession();
};

export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForRestore(auth);
  return auth.isAuthenticated() ? true : router.createUrlTree(['/auth']);
};

/** /auth is only for logged-out users; a logged-in user goes to the home of their role. */
export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForRestore(auth);
  return auth.isAuthenticated() ? router.createUrlTree([homeForRole(auth.currentUser()?.role)]) : true;
};
