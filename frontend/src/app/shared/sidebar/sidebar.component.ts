import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { isObjectId } from '../../core/text.utils';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icons';

export interface MenuItem {
  label: string;
  icon: IconName;
  link: string[];
}
export interface MenuSection {
  title: string;
  items: MenuItem[];
}

/** Menus per role (UX only: every permission is enforced by the API). */
export const menuForRole = (role: string | null | undefined, investigationId: string | null): MenuSection[] => {
  if (role === 'investigator') {
    const sections: MenuSection[] = [
      { title: 'Workspace', items: [{ label: 'Investigations', icon: 'search', link: ['/investigation'] }] },
    ];
    if (investigationId && isObjectId(investigationId)) {
      sections.push({
        title: 'Current investigation',
        items: [
          { label: 'Graph', icon: 'network', link: ['/graph', investigationId] },
          { label: 'Timeline', icon: 'clock', link: ['/timeline', investigationId] },
          { label: 'Report', icon: 'file-text', link: ['/report', investigationId] },
        ],
      });
    }
    return sections;
  }
  if (role === 'admin') {
    return [{ title: 'Administration', items: [{ label: 'Users, audit & sources', icon: 'users', link: ['/admin'] }] }];
  }
  return [{ title: 'Account', items: [{ label: 'No access', icon: 'shield-x', link: ['/no-access'] }] }];
};

/** Investigation id from /graph/:id, /timeline/:id or /report/:id. */
export const investigationIdFromUrl = (url: string): string | null => {
  const m = /^\/(?:graph|timeline|report)\/([^/?#]+)/.exec(url);
  return m && isObjectId(m[1]) ? m[1] : null;
};

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, IconComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <nav class="sidebar" [class.open]="open()" aria-label="Main">
      <div class="brand">
        <span class="seal" aria-hidden="true"><app-icon name="search" [size]="20" /></span>
        <span class="brand-text"><span class="eyebrow">Case file</span><span class="name">ShadowTrace</span></span>
      </div>
      @for (section of sections(); track section.title) {
        <div class="section">
          <p class="section-title">{{ section.title }}</p>
          <ul>
            @for (item of section.items; track item.label) {
              <li>
                <a [routerLink]="item.link" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: false }" (click)="navigate.emit()">
                  <app-icon [name]="item.icon" /> <span>{{ item.label }}</span>
                </a>
              </li>
            }
          </ul>
        </div>
      }
    </nav>
  `,
  styles: [`
    .sidebar { width: 240px; height: 100%; background: var(--surface); border-right: 1px solid var(--border); padding: var(--sp-4) var(--sp-3); display: flex; flex-direction: column; gap: var(--sp-5); box-shadow: 4px 0 18px rgb(0 0 0 / 0.18); }
    .brand { display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-1); }
    .seal { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; border-radius: 50%; color: var(--primary); border: 3px double var(--primary); transform: rotate(-8deg); transition: transform var(--dur) ease; }
    .brand:hover .seal { transform: rotate(8deg) scale(1.05); }
    .brand-text { display: flex; flex-direction: column; line-height: 1.15; }
    .name { font-family: var(--font-display); font-weight: 700; font-size: var(--fs-lg); color: var(--text); }
    .section-title { margin: 0 0 var(--sp-2); padding: 0 var(--sp-2); font-family: var(--font-display); font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-muted); border-bottom: 1px dashed var(--border); padding-bottom: var(--sp-1); }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
    a { position: relative; display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border-radius: var(--radius-sm); color: var(--text); text-decoration: none; transition: background var(--dur) ease, padding var(--dur) ease; }
    a:hover { background: var(--surface-2); color: var(--text); padding-left: calc(var(--sp-3) + 4px); }
    /* active item: tied with the red thread */
    a.active { background: var(--surface-2); font-weight: 700; }
    a.active::before { content: ''; position: absolute; left: -4px; top: 50%; width: 9px; height: 9px; margin-top: -4.5px; border-radius: 50%; background: var(--pin); box-shadow: 0 0 0 2px var(--surface); }
    a.active::after { content: ''; position: absolute; left: 0; right: var(--sp-3); bottom: 3px; border-bottom: 2px solid var(--thread); opacity: 0.8; }
  `],
})
export class SidebarComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly open = input(false);
  readonly navigate = output<void>();
  private readonly investigationId = signal<string | null>(investigationIdFromUrl(this.router.url));

  constructor() {
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((e) => this.investigationId.set(investigationIdFromUrl(e.urlAfterRedirects)));
  }

  sections(): MenuSection[] {
    return menuForRole(this.auth.currentUser()?.role, this.investigationId());
  }
}
