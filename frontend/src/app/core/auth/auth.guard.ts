import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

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

export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForRestore(auth);
  return auth.isAuthenticated() ? router.createUrlTree(['/investigation']) : true;
};
