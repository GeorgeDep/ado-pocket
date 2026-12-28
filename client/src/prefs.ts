import { useSyncExternalStore } from 'react';
import { type ThemeId, TOKENS, themeOf } from '../../shared/themes';
import { applySize, keepingPlaces } from './size';

export type Theme = 'system' | 'light' | 'dark';
export type Prefs = {
  theme: Theme;
  colors: ThemeId;
  size: number;
  wrap: boolean;
  split: boolean;
  ignoreSpace: boolean;
  newestFirst: boolean;
  listOpen: boolean;
  listWidth: number;
  filesWidth: number;
  ticketWidth: number | null;
  repos: string[];
  runsView: 'deployments' | 'all' | 'environments';
  collapsed: string[];
  boardTeam: string;
  boardLevel: string;
  /** What each team is narrowed to: the id of a sprint, or `current`. */
  boardSprints: Record<string, string>;
  boardMine: boolean;
  askedAboutNotifications: boolean;
};

const KEY = 'prefs';
const phoneSized = window.matchMedia('(max-width: 760px)');
const defaults: Prefs = {
  theme: 'system',
  colors: 'github',
  size: 100,
  wrap: phoneSized.matches,
  split: false,
  ignoreSpace: false,
  newestFirst: true,
  listOpen: true,
  listWidth: 280,
  filesWidth: 310,
  ticketWidth: null,
  repos: [],
  runsView: 'deployments',
  collapsed: [],
  boardTeam: '',
  boardLevel: '',
  boardSprints: {},
  boardMine: false,
  askedAboutNotifications: false,
};

function load(): Prefs {
  try {
    const { repo, ...saved } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { ...defaults, ...(repo ? { repos: [repo] } : {}), ...saved };
  } catch {
    return defaults;
  }
}

let prefs = load();
applySize(prefs.size);
const listeners = new Set<() => void>();

export const isDark = () =>
  prefs.theme === 'dark' ||
  (prefs.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

export function applyTheme() {
  const dark = isDark();
  const palette = themeOf(prefs.colors)[dark ? 'dark' : 'light'];
  const root = document.documentElement;
  const before = `${root.dataset.theme}${root.style.getPropertyValue('--alt')}`;
  root.dataset.theme = dark ? 'dark' : 'light';
  for (const token of TOKENS) root.style.setProperty(`--${token}`, palette[token]);
  if (before !== `${root.dataset.theme}${palette.alt}`) matchThemeColor();
}

const COVER_MS = 280;

/** Matches `theme-color` to what covers the app, until the function it returns is called. */
export function coverStatusBar(): () => void {
  if (!phoneSized.matches) return () => {};
  window.setTimeout(matchThemeColor, COVER_MS);
  return matchThemeColor;
}

function matchThemeColor() {
  const strip = document.querySelector('.status-bar');
  if (!strip) return;
  const color = getComputedStyle(strip).backgroundColor;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.setAttribute('content', color);
}

export function setPrefs(change: Partial<Prefs>) {
  const resized = change.size !== undefined && change.size !== prefs.size;
  prefs = { ...prefs, ...change };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  applyTheme();
  const tell = () => {
    for (const fn of listeners) fn();
  };
  if (!resized) return tell();
  keepingPlaces(() => {
    applySize(prefs.size);
    tell();
    matchThemeColor();
  });
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

export const usePrefs = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => prefs,
  );
