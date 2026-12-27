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
  listOpen: boolean;
  listWidth: number;
  filesWidth: number;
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
  listOpen: true,
  listWidth: 280,
  filesWidth: 310,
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
  if (before !== `${root.dataset.theme}${palette.alt}`) paintStatusBar();
}

const COVER_MS = 280;
type Cover = 'sheet' | 'pictures';
const covers: Cover[] = [];

/** Matches the status bar to what covers the app, until the function it returns is called. */
export function coverStatusBar(cover: Cover): () => void {
  if (!phoneSized.matches) return () => {};
  covers.push(cover);
  window.setTimeout(paintStatusBar, COVER_MS);
  return () => {
    covers.splice(covers.lastIndexOf(cover), 1);
    paintStatusBar();
  };
}

// Home Screen apps only re-read the status bar colour when a fixed element appears at the top edge, in front of
// everything else there. An open dialog is in front of the page and makes it inert: https://webkit.org/b/325807
function paintStatusBar() {
  const strip = document.createElement('div');
  strip.className = 'status-bar-strip';
  strip.popover = 'manual';
  strip.dataset.cover = covers.at(-1) ?? '';
  const dialogs = document.querySelectorAll('dialog[open]');
  (dialogs[dialogs.length - 1] ?? document.body).append(strip);
  strip.showPopover?.();
  const color = getComputedStyle(strip).backgroundColor;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]'))
    meta.setAttribute('content', color);
  requestAnimationFrame(() => requestAnimationFrame(() => strip.remove()));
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
    paintStatusBar();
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
