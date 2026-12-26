import { DOCUMENT, Injectable, inject, signal } from '@angular/core';

export type Theme = 'light' | 'dark';

/** The ONLY storage use in the app: key "st-theme", value "light" or "dark", validated on read. */
export const THEME_STORAGE_KEY = 'st-theme';

export const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly doc = inject(DOCUMENT);
  readonly theme = signal<Theme>('dark');

  constructor() {
    this.theme.set(this.stored() ?? this.preferred());
    this.apply();
  }

  toggle(): void {
    this.set(this.theme() === 'dark' ? 'light' : 'dark');
  }

  set(theme: Theme): void {
    if (!isTheme(theme)) return;
    this.theme.set(theme);
    this.apply();
    try {
      this.doc.defaultView?.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* storage unavailable (private mode, quota): the choice just isn't persisted */
    }
  }

  private stored(): Theme | null {
    try {
      const v = this.doc.defaultView?.localStorage.getItem(THEME_STORAGE_KEY);
      return isTheme(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** First load: honor prefers-color-scheme; dark ("security console") is the default. */
  private preferred(): Theme {
    try {
      return this.doc.defaultView?.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }

  private apply(): void {
    const root = this.doc.documentElement;
    root.setAttribute('data-theme', this.theme());
    root.style.colorScheme = this.theme();
  }
}
