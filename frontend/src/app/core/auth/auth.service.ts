import { Injectable, computed, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, finalize, map, of, shareReplay, tap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { LoginResponse, RefreshResponse, User } from './auth.models';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly apiUrl = environment.apiUrl;
  private readonly accessToken = signal<string | null>(null);
  private readonly user = signal<User | null>(null);
  private readonly restored = signal(false);
  private refreshInFlight$: Observable<string> | null = null;

  readonly currentUser = this.user.asReadonly();
  readonly isAuthenticated = computed(() => !!this.accessToken() && !!this.user());

  constructor(private readonly http: HttpClient) {}

  getAccessToken(): string | null {
    return this.accessToken();
  }

  isRestored(): boolean {
    return this.restored();
  }

  login(email: string, password: string): Observable<User> {
    return this.http
      .post<LoginResponse>(
        `${this.apiUrl}/auth/login`,
        { email, password },
        { withCredentials: true }
      )
      .pipe(
        tap((res) => this.setSession(res.accessToken, res.user)),
        map((res) => res.user)
      );
  }

  register(email: string, password: string): Observable<User> {
    return this.http.post<User>(
      `${this.apiUrl}/auth/register`,
      { email, password },
      { withCredentials: true }
    );
  }

  logout(): Observable<void> {
    return this.http
      .post<void>(`${this.apiUrl}/auth/logout`, {}, { withCredentials: true })
      .pipe(
        catchError(() => of(void 0)),
        finalize(() => this.clearSession())
      );
  }

  refresh(): Observable<string> {
    if (this.refreshInFlight$) {
      return this.refreshInFlight$;
    }

    const request$ = this.http
      .post<RefreshResponse>(`${this.apiUrl}/auth/refresh`, {}, { withCredentials: true })
      .pipe(
        map((res) => res.accessToken),
        tap((token) => this.accessToken.set(token)),
        catchError((err) => {
          this.clearSession();
          return throwError(() => err);
        }),
        finalize(() => {
          this.refreshInFlight$ = null;
        }),
        shareReplay(1)
      );

    this.refreshInFlight$ = request$;
    return request$;
  }

  restoreSession(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.refresh()
        .pipe(
          tap((token) => this.accessToken.set(token)),
          map((token) =>
            this.http.get<User>(`${this.apiUrl}/auth/me`, {
              headers: { Authorization: `Bearer ${token}` },
              withCredentials: true,
            })
          )
        )
        .subscribe({
          next: (me$) => {
            me$.subscribe({
              next: (user) => {
                this.user.set(user);
                this.restored.set(true);
                resolve();
              },
              error: () => {
                this.clearSession();
                this.restored.set(true);
                resolve();
              },
            });
          },
          error: () => {
            this.clearSession();
            this.restored.set(true);
            resolve();
          },
        });
    });
  }

  clearSession(): void {
    this.accessToken.set(null);
    this.user.set(null);
  }

  private setSession(token: string, user: User): void {
    this.accessToken.set(token);
    this.user.set(user);
  }
}
