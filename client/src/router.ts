import { useSyncExternalStore } from 'react';

export type Tab = 'conversation' | 'changes' | 'commits';
export type Compare = { commit: string | null; since: number | null };
export type Section = 'prs' | 'pipelines' | 'board';
export type TestId = { run: number; id: number };
export type Reading = {
  path: string | null;
  text: string;
  at: string | null;
  line: number | null;
  top: number | null;
};
export type Route = Compare & {
  section: Section;
  pr: number | null;
  tab: Tab;
  file: string | null;
  reading: Reading | null;
  thread: number | null;
  run: number | null;
  step: string | null;
  test: TestId | null;
  item: number | null;
  setup: boolean;
  connect: 'ask' | 'done' | null;
  join: boolean;
  phone: 'join' | 'install' | null;
};

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export const everything: Compare = { commit: null, since: null };

export const paths = {
  list: '/',
  pr: (id: number, tab: Tab = 'conversation') => `/pr/${id}${tab === 'conversation' ? '' : `/${tab}`}`,
  thread: (id: number, thread: number) => `/pr/${id}?thread=${thread}`,
  changes: (id: number, compare: Compare = everything) => `/pr/${id}/changes${search(compare)}`,
  file: (id: number, path: string, compare: Compare = everything) =>
    `/pr/${id}/changes/${encodePath(path)}${search(compare)}`,
  code: (id: number, path: string, place: Pick<Reading, 'at'> & Partial<Reading>) =>
    `/pr/${id}/code/${encodePath(path)}${query({ at: place.at, line: place.line, top: place.top })}`,
  search: (id: number, text: string) => `/pr/${id}/code${query({ q: text || null })}`,
  pipelines: '/pipelines',
  run: (id: number) => `/runs/${id}`,
  log: (id: number, step: string) => `/runs/${id}/log/${step}`,
  test: (id: number, test: TestId) => `/runs/${id}/test/${test.run}/${test.id}`,
  board: '/board',
  item: (id: number) => `/items/${id}`,
};

function query(values: Record<string, string | number | null | undefined>): string {
  const given = Object.entries(values).flatMap(([k, v]) => (v == null ? [] : [[k, `${v}`]]));
  return given.length > 0 ? `?${new URLSearchParams(given)}` : '';
}

function search({ commit, since }: Compare): string {
  if (commit) return `?commit=${commit}`;
  return since === null ? '' : `?since=${since}`;
}

export function parseRoute(url: { pathname: string; search: string }): Route {
  const [root, id, tab, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(url.search);
  const number = (key: string) => (query.has(key) ? Number(query.get(key)) : null);
  const pr = root === 'pr' && Number(id) > 0 ? Number(id) : null;
  const run = root === 'runs' && Number(id) > 0 ? Number(id) : null;
  const item = root === 'items' && Number(id) > 0 ? Number(id) : null;
  return {
    section: run || root === 'pipelines' ? 'pipelines' : item || root === 'board' ? 'board' : 'prs',
    pr,
    tab:
      pr && tab === 'code'
        ? 'changes'
        : pr && (tab === 'changes' || tab === 'commits')
          ? tab
          : 'conversation',
    file: pr && tab === 'changes' && rest.length > 0 ? rest.join('/') : null,
    reading:
      pr && tab === 'code'
        ? {
            path: rest.length > 0 ? rest.join('/') : null,
            text: query.get('q') ?? '',
            at: query.get('at'),
            line: number('line'),
            top: number('top'),
          }
        : null,
    commit: query.get('commit'),
    since: number('since'),
    thread: number('thread'),
    run,
    step: run && tab === 'log' ? (rest[0] ?? null) : null,
    test:
      run && tab === 'test' && Number(rest[0]) > 0 && Number(rest[1]) > 0
        ? { run: Number(rest[0]), id: Number(rest[1]) }
        : null,
    item,
    setup: root === 'setup',
    connect: root === 'connect' ? 'ask' : root === 'connected' ? 'done' : null,
    join: query.has('join'),
    phone: root === 'join' || root === 'install' ? root : null,
  };
}

type Entry = { from?: string; trail?: string[] } | null;
type Snapshot = { route: Route; trail: string[]; animate: boolean };

const here = () => window.location.pathname + window.location.search;
export const parsePath = (path: string) => parseRoute(new URL(path, window.location.origin));

function screenOf({ pr, file, reading, run, step, test, item }: Route): string {
  if (reading) return `pr/${pr}/${reading.path === null ? 'search' : 'code'}`;
  if (pr) return file ? `pr/${pr}/file` : `pr/${pr}`;
  if (run) return step ? `run/${run}/log` : test ? `run/${run}/test` : `run/${run}`;
  if (item) return `item/${item}`;
  return 'lists';
}
const sameScreen = (a: string, b: string) => screenOf(parsePath(a)) === screenOf(parsePath(b));

function parents({ pr, file, reading, run, step, test, item, commit, since }: Route): string[] {
  if (pr) return file || reading ? [paths.list, paths.changes(pr, { commit, since })] : [paths.list];
  if (run) return step || test ? [paths.pipelines, paths.run(run)] : [paths.pipelines];
  if (item) return [paths.board];
  return [];
}

function trailTo(to: string, over: boolean): string[] {
  const { trail } = snapshot;
  if (over) return [...trail, here()];
  if (sameScreen(to, here())) return trail;
  const usual = parents(parsePath(to));
  const parent = usual.at(-1);
  if (parent && sameScreen(parent, here())) return [...trail, here()];
  const above = trail.findIndex((path) => sameScreen(path, to));
  return above >= 0 ? trail.slice(0, above) : usual;
}

export function beneath(route: Route, trail: string[]): Route {
  if (!route.reading || route.pr === null) return route;
  const under = trail.map(parsePath).findLast((r) => r.pr === route.pr && !r.reading);
  return under ?? parsePath(paths.changes(route.pr));
}

const listeners = new Set<() => void>();
let snapshot = read(false);
let backRequested = false;

function read(animate: boolean): Snapshot {
  const route = parseRoute(window.location);
  return { route, trail: (history.state as Entry)?.trail ?? parents(route), animate };
}

function publish(animate: boolean) {
  snapshot = read(animate);
  for (const fn of listeners) fn();
}

window.addEventListener('popstate', () => {
  publish(backRequested);
  backRequested = false;
});

export function navigate(to: string, { replace = false, animate = true, over = false } = {}) {
  if (to === here()) return;
  const from = replace ? (history.state as Entry)?.from : here();
  const entry: Entry = { from, trail: trailTo(to, over) };
  if (replace) history.replaceState(entry, '', to);
  else history.pushState(entry, '', to);
  publish(animate);
}

export function goUp() {
  const parent = snapshot.trail.at(-1) ?? paths.list;
  const from = (history.state as Entry)?.from;
  if (from !== undefined && sameScreen(from, parent)) {
    backRequested = true;
    history.back();
  } else {
    navigate(parent, { replace: true });
  }
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const useNavigation = () => useSyncExternalStore(subscribe, () => snapshot);
export const useRoute = () => useNavigation().route;
