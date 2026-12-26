import { TestBed } from '@angular/core/testing';
import { THEME_STORAGE_KEY, ThemeService, isTheme } from './theme.service';

describe('ThemeService', () => {
  let stored: Record<string, string>;
  let prefersLight: boolean;

  const create = (): ThemeService => {
    TestBed.resetTestingModule();
    return TestBed.inject(ThemeService);
  };

  beforeEach(() => {
    stored = {};
    prefersLight = false;
    spyOn(Storage.prototype, 'getItem').and.callFake((k: string) => (k in stored ? stored[k] : null));
    spyOn(Storage.prototype, 'setItem').and.callFake((k: string, v: string) => {
      stored[k] = String(v);
    });
    spyOn(window, 'matchMedia').and.callFake((q: string) => ({ matches: q.includes('light') && prefersLight }) as MediaQueryList);
  });

  afterEach(() => document.documentElement.removeAttribute('data-theme'));

  it('isTheme accepts only "light" and "dark"', () => {
    expect(isTheme('light')).toBeTrue();
    expect(isTheme('dark')).toBeTrue();
    for (const v of ['Light', 'DARK', '"dark"', '', 'purple', null, undefined, 1, {}]) expect(isTheme(v)).toBeFalse();
  });

  it('defaults to dark, applies it to <html> and does not write storage on first load', () => {
    const t = create();
    expect(t.theme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(Storage.prototype.setItem).not.toHaveBeenCalled();
  });

  it('honors prefers-color-scheme: light on first load', () => {
    prefersLight = true;
    expect(create().theme()).toBe('light');
  });

  it('an invalid stored value falls back safely to the preferred theme', () => {
    for (const bad of ['purple', '"light"', '', 'DARK', '<script>', 'light; dark']) {
      stored[THEME_STORAGE_KEY] = bad;
      prefersLight = true;
      expect(create().theme()).withContext(bad).toBe('light');
      prefersLight = false;
      expect(create().theme()).withContext(bad).toBe('dark');
    }
  });

  it('a valid stored value wins over the preference', () => {
    stored[THEME_STORAGE_KEY] = 'light';
    prefersLight = false;
    expect(create().theme()).toBe('light');
  });

  it('toggle persists only "light"/"dark" under "st-theme"', () => {
    const t = create();
    t.toggle();
    expect(t.theme()).toBe('light');
    expect(stored).toEqual({ [THEME_STORAGE_KEY]: 'light' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    t.toggle();
    expect(stored).toEqual({ [THEME_STORAGE_KEY]: 'dark' });
    t.set('neon' as never);
    expect(t.theme()).toBe('dark');
    expect(stored).toEqual({ [THEME_STORAGE_KEY]: 'dark' });
  });

  it('storage that throws (private mode) never breaks the app', () => {
    (Storage.prototype.getItem as jasmine.Spy).and.throwError('denied');
    (Storage.prototype.setItem as jasmine.Spy).and.throwError('denied');
    const t = create();
    expect(t.theme()).toBe('dark');
    expect(() => t.toggle()).not.toThrow();
    expect(t.theme()).toBe('light');
  });
});
