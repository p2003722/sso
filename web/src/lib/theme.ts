export type ThemeMode = 'light' | 'dark' | 'system';

const KEY = 'sso_theme';

export function getThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const s = localStorage.getItem(KEY) as ThemeMode | null;
    return s === 'light' || s === 'dark' || s === 'system' ? s : 'system';
  } catch {
    return 'system';
  }
}

export function applyThemeMode(mode: ThemeMode) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const active = mode === 'system' ? (mq.matches ? 'dark' : 'light') : mode;
  const root = document.documentElement;
  root.classList.toggle('dark', active === 'dark');
  root.setAttribute('data-theme', active);
  root.style.colorScheme = active;
}

export function setThemeMode(mode: ThemeMode) {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // 忽略受限存储环境
  }
  applyThemeMode(mode);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ThemeMode>('sso:theme-change', { detail: mode }));
  }
}

export function effectiveTheme(): 'light' | 'dark' {
  const m = getThemeMode();
  if (m !== 'system') return m;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 亮↔暗快捷切换（命令面板用），返回切换后的模式 */
export function toggleTheme(): ThemeMode {
  const next: ThemeMode = effectiveTheme() === 'dark' ? 'light' : 'dark';
  setThemeMode(next);
  return next;
}
