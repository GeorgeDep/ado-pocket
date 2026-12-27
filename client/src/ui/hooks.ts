import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { usePrefs } from '../prefs';

function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (fn: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', fn);
      return () => media.removeEventListener('change', fn);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

export const usePhone = () => useMedia('(max-width: 760px)');
export const useRoomy = () => useMedia(`(min-width: ${11 * usePrefs().size}px)`);
export const useTouch = () => useMedia('(hover: none)');

export function useTick(running: boolean, everyMs = 1000) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((n) => n + 1), everyMs);
    return () => window.clearInterval(timer);
  }, [running, everyMs]);
}
export const useMinuteTick = () => useTick(true, 30_000);

/** The value once it has stayed the same for a moment. */
export function useSettled<T>(value: T, afterMs: number): T {
  const [settled, settle] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => settle(value), afterMs);
    return () => window.clearTimeout(timer);
  }, [value, afterMs]);
  return settled;
}

export function trackKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const update = () => {
    const covered = window.innerHeight - viewport.height - viewport.offsetTop;
    const keyboard = viewport.scale === 1 ? Math.max(0, Math.round(covered)) : 0;
    document.documentElement.style.setProperty('--keyboard', `${keyboard}px`);
    document.documentElement.toggleAttribute('data-keyboard', keyboard > 80);
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
}
