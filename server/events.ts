import type { ServerEvent } from '../shared/types';

export type Events = ReturnType<typeof createEvents>;

export function createEvents() {
  const listeners = new Set<(e: ServerEvent) => void>();
  const heard = Promise.withResolvers<void>();
  let watched = false;
  return {
    heard: heard.promise,
    emit(e: ServerEvent) {
      for (const fn of listeners) fn(e);
    },
    subscribe(fn: (e: ServerEvent) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    /** Someone listens, and `watching` says whether they also look at this project. */
    attend(watching: boolean) {
      watched = watching;
      heard.resolve();
    },
    watched: () => watched,
  };
}
