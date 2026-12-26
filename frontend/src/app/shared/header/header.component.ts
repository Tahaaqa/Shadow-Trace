import { Component, ChangeDetectionStrategy, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { AuthService } from '../../core/auth/auth.service';
import { ThemeService } from '../../core/theme/theme.service';
import { IconComponent } from '../icon/icon.component';

/** Top bar: menu toggle (mobile), user, role badge, theme toggle, logout. */
@Component({
  selector: 'app-header',
  standalone: true,
  imports: [RouterLink, IconComponent],
  template: `
    <header class="topbar">
      <div class="left">
        @if (auth.isAuthenticated()) {
          <button type="button" class="menu-btn" (click)="toggleMenu.emit()" [attr.aria-expanded]="menuOpen()" aria-controls="app-sidebar">
            <app-icon [name]="menuOpen() ? 'x' : 'menu'" /> <span>Menu</span>
          </button>
        } @else {
          <span class="brand"><span class="eyebrow">Case file ·</span> ShadowTrace</span>
        }
      </div>
      <div class="right">
        <button type="button" class="theme-btn" (click)="theme.toggle()" [attr.aria-label]="theme.theme() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'">
          <app-icon [name]="theme.theme() === 'dark' ? 'sun' : 'moon'" />
          <span>{{ theme.theme() === 'dark' ? 'Light' : 'Dark' }}</span>
        </button>
        @if (auth.isAuthenticated()) {
          <span class="user"><app-icon name="user" /> <span class="email">{{ auth.currentUser()?.email }}</span></span>
          <span class="stamp role" [attr.data-role]="auth.currentUser()?.role">{{ auth.currentUser()?.role || 'no role' }}</span>
          <button type="button" (click)="logout()"><app-icon name="log-out" /> <span>Logout</span></button>
        } @else {
          <a routerLink="/auth">Login</a>
        }
      </div>
    </header>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .topbar { display: flex; gap: var(--sp-3); align-items: center; justify-content: space-between; padding: var(--sp-2) var(--sp-4); background: color-mix(in srgb, var(--surface) 88%, transparent); backdrop-filter: blur(6px); border-bottom: 1px solid var(--border); min-height: 56px; flex-wrap: wrap; position: sticky; top: 0; z-index: 20; }
    .left, .right { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }
    .brand { display: inline-flex; gap: var(--sp-2); align-items: baseline; font-family: var(--font-display); font-weight: 700; font-size: var(--fs-lg); color: var(--text); }
    .menu-btn { display: none; }
    button { display: inline-flex; gap: var(--sp-1); align-items: center; padding: 0.35rem 0.7rem; }
    .user { display: inline-flex; gap: var(--sp-1); align-items: center; color: var(--text-muted); font-size: var(--fs-sm); }
    .email { max-width: 26ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .role { color: var(--primary); }
    @media (max-width: 800px) { .menu-btn { display: inline-flex; } .email { max-width: 14ch; } }
  `],
})
export class HeaderComponent {
  readonly auth = inject(AuthService);
  readonly theme = inject(ThemeService);
  private readonly router = inject(Router);
  readonly menuOpen = input(false);
  readonly toggleMenu = output<void>();

  logout(): void {
    this.auth.logout().subscribe({
      next: () => void this.router.navigate(['/auth']),
      error: () => void this.router.navigate(['/auth']),
    });
  }
}
