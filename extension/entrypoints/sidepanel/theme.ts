export type Theme = 'light' | 'dark';

const KEY = 'nextkinhr-theme';

/** Light unless the user has explicitly chosen dark. */
export function getTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Storage unavailable: the choice just won't persist.
  }
}
