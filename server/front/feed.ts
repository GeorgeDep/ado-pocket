import type { ServerEvent } from '../../shared/types';

/** `space` is null for what concerns all of them. */
type Listener = (space: string | null, event: ServerEvent) => void;
export type EventFeed = ReturnType<typeof createFeed>;

export function createFeed() {
  const listeners = new Set<Listener>();
  return {
    emit(space: string | null, event: ServerEvent) {
      for (const fn of listeners) fn(space, event);
    },
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
