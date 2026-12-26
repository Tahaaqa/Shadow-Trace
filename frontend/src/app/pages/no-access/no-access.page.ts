import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-no-access-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <section class="card pinned">
      <span class="stamp denied" aria-hidden="true">Access denied</span>
      <h1>No access</h1>
      <p>
        You are logged in with the role <strong>{{ role() }}</strong>. This role has no access to the
        investigation tools.
      </p>
      <p class="muted">Ask an administrator if you need investigator access.</p>
      <button type="button" (click)="logout()">Logout</button>
    </section>
  `,
  styles: [`.denied { color: var(--danger); font-size: var(--fs-md); margin-bottom: var(--sp-3); }`],
})
export class NoAccessPage {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  role(): string {
    const r = this.auth.currentUser()?.role;
    return typeof r === 'string' && r ? r.slice(0, 40) : 'unknown';
  }

  logout(): void {
    this.auth.logout().subscribe({
      next: () => void this.router.navigate(['/auth']),
      error: () => void this.router.navigate(['/auth']),
    });
  }
}
