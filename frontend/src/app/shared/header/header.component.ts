import { Component } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <header class="topbar">
      <div class="brand">ShadowTrace</div>
      <nav class="nav" *ngIf="auth.isAuthenticated()">
        <a routerLink="/investigation">Investigation</a>
        <a routerLink="/graph">Graph</a>
        <a routerLink="/timeline">Timeline</a>
        <a routerLink="/report">Report</a>
        <a routerLink="/admin" *ngIf="auth.currentUser()?.role === 'admin'">Admin</a>
      </nav>
      <div class="user" *ngIf="auth.isAuthenticated(); else guest">
        <span class="meta">{{ auth.currentUser()?.email }} ({{ auth.currentUser()?.role }})</span>
        <button type="button" (click)="logout()">Logout</button>
      </div>
      <ng-template #guest>
        <a routerLink="/auth">Login</a>
      </ng-template>
    </header>
  `,
  styles: [
    `
      .topbar { display:flex; gap:1rem; align-items:center; justify-content:space-between; padding:0.75rem 1rem; border-bottom:1px solid #ddd; flex-wrap:wrap; }
      .brand { font-weight:700; }
      .nav, .user { display:flex; gap:0.75rem; align-items:center; flex-wrap:wrap; }
      a { color:#1f2937; text-decoration:none; }
      a:hover { text-decoration:underline; }
      button { padding:0.35rem 0.7rem; cursor:pointer; }
      .meta { font-size:0.9rem; color:#374151; }
    `,
  ],
})
export class HeaderComponent {
  constructor(public readonly auth: AuthService, private readonly router: Router) {}

  logout(): void {
    this.auth.logout().subscribe({
      next: () => void this.router.navigate(['/auth']),
      error: () => void this.router.navigate(['/auth']),
    });
  }
}
