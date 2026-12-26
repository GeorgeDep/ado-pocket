import type { ServerEvent } from '../shared/types';

export type Events = ReturnType<typeof createEvents>;

export function createEvents() {
  const listeners = new Map<(e: ServerEvent) => void, { watching: boolean }>();
  const heard = Promise.withResolvers<void>();
  return {
    heard: heard.promise,
    emit(e: ServerEvent) {
      for (const fn of listeners.keys()) fn(e);
    },
    subscribe(fn: (e: ServerEvent) => void, watching = true) {
      listeners.set(fn, { watching });
      heard.resolve();
      return () => {
        listeners.delete(fn);
      };
    },
    watched: () => [...listeners.values()].some((l) => l.watching),
  };
}
