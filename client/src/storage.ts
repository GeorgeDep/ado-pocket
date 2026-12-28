import { del, get, keys, set } from 'idb-keyval';

const CACHE = 'REACT_QUERY_OFFLINE_CACHE';
const OF_A_SPACE = /^([a-z0-9]{8}):/;
const HOME = 'home';
const HOME_TEXTS = /^text:|^place$/;

export type SpaceStorage = ReturnType<typeof storageOf>;

/** What a space keeps on this device. The first one uses the names from before there were several. */
export function storageOf({ id, home }: { id: string; home: boolean }) {
  const own = (name: string) => (home ? name : `${id}:${name}`);
  let open = true;
  return {
    /** Nothing is written from now on, also not what is still on its way. */
    close() {
      open = false;
    },
    get: (name: string) => localStorage.getItem(own(name)),
    set(name: string, value: string | null) {
      if (!open) return;
      if (value === null) localStorage.removeItem(own(name));
      else localStorage.setItem(own(name), value);
    },
    session: {
      get: (name: string) => sessionStorage.getItem(own(name)),
      set: (name: string, value: string) => sessionStorage.setItem(own(name), value),
    },
    cache: {
      getItem: (name: string) => get(own(name)),
      setItem: async (name: string, value: unknown) => {
        if (open) await set(own(name), value);
      },
      removeItem: (name: string) => del(own(name)),
    },
  };
}

/** Whether the first space is another one than on the last visit, whose data still has the names of this one. */
export function isFirstNew(spaces: { id: string; home: boolean }[]) {
  const before = localStorage.getItem(HOME);
  return before !== null && before !== (spaces.find((s) => s.home)?.id ?? '');
}

/**
 * Deletes what is left of spaces that are gone, and of the first one when another took its place.
 * `chosen` names what the first one keeps between the preferences that all spaces share.
 */
export async function forgetOthers(spaces: { id: string; home: boolean }[], chosen: string[]) {
  const known = new Set(spaces.map((s) => s.id));
  const isGone = (name: string) => {
    const id = OF_A_SPACE.exec(name)?.[1];
    return id !== undefined && !known.has(id);
  };
  const homeIsGone = isFirstNew(spaces);
  for (const store of [localStorage, sessionStorage])
    for (const name of Object.keys(store))
      if (isGone(name) || (homeIsGone && HOME_TEXTS.test(name))) store.removeItem(name);
  for (const name of await keys())
    if (typeof name === 'string' && (isGone(name) || (homeIsGone && name === CACHE))) await del(name);
  if (homeIsGone) {
    const prefs = JSON.parse(localStorage.getItem('prefs') ?? '{}');
    for (const name of chosen) delete prefs[name];
    localStorage.setItem('prefs', JSON.stringify(prefs));
  }
  localStorage.setItem(HOME, spaces.find((s) => s.home)?.id ?? '');
}

/** Deletes the copies of what the server said; what was written or chosen here stays. */
export async function forgetCaches() {
  for (const name of await keys()) if (typeof name === 'string' && name.endsWith(CACHE)) await del(name);
}
