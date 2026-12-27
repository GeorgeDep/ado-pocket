import { type RefObject, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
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

/**
 * Keeps the chosen tab in the middle of a strip that scrolls, also when anything in it gets another width, unless
 * the strip is `held` by a finger.
 */
export function useTabInView(
  strip: RefObject<HTMLElement | null>,
  chosen: string | undefined,
  held?: RefObject<boolean>,
) {
  const phone = usePhone();
  useEffect(() => {
    const el = strip.current;
    const tab = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !tab) return;
    const observer = new ResizeObserver(() => {
      if (held?.current) return;
      el.scrollTo({ left: tab.offsetLeft - (el.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth' });
    });
    for (const sized of [el, ...el.children]) observer.observe(sized);
    return () => observer.disconnect();
  }, [strip, chosen, phone, held]);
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
