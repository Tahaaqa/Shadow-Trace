import {
  HttpContextToken,
  HttpErrorResponse,
  HttpInterceptorFn,
} from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, switchMap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

const RETRIED = new HttpContextToken<boolean>(() => false);

const isExcludedAuthUrl = (url: string): boolean => {
  const login = `${environment.apiUrl}/auth/login`;
  const register = `${environment.apiUrl}/auth/register`;
  const refresh = `${environment.apiUrl}/auth/refresh`;
  return url === login || url === register || url === refresh;
};

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const isApiRequest = req.url.startsWith(environment.apiUrl);
  const token = auth.getAccessToken();

  let authReq = req;
  if (isApiRequest && token && !isExcludedAuthUrl(req.url)) {
    authReq = req.clone({
      setHeaders: { Authorization: `Bearer ${token}` },
    });
  }

  return next(authReq).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) {
        return throwError(() => error);
      }

      if (!isApiRequest || isExcludedAuthUrl(req.url) || req.context.get(RETRIED)) {
        return throwError(() => error);
      }

      return auth.refresh().pipe(
        switchMap((newToken) => {
          const retryReq = req.clone({
            setHeaders: { Authorization: `Bearer ${newToken}` },
            context: req.context.set(RETRIED, true),
          });
          return next(retryReq);
        }),
        catchError((refreshError) => {
          auth.clearSession();
          void router.navigate(['/auth']);
          return throwError(() => refreshError);
        })
      );
    })
  );
};
