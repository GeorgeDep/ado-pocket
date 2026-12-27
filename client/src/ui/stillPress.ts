import type { TouchEvent } from 'react';

const HOLD_MS = 500;
const ANSWER_MS = 100;
const STILL = 10;

export type Point = { x: number; y: number };

/** Calls back when one finger rests on the element. Lifting that finger then does nothing else. */
export function stillPress<T extends HTMLElement>(onPress: (el: T, at: Point) => void) {
  const onTouchStart = (e: TouchEvent<T>) => {
    const el = e.currentTarget;
    const finger = e.touches[0];
    if (!finger || e.touches.length > 1) return;
    const at = { x: finger.clientX, y: finger.clientY };
    const ended = new AbortController();
    const { signal } = ended;
    let pressed = false;

    const end = () => {
      window.clearTimeout(answer);
      window.clearTimeout(hold);
      el.removeAttribute('data-held');
      ended.abort();
    };
    const refuse = (next: globalThis.TouchEvent) => {
      if (next.cancelable) next.preventDefault();
    };
    const press = () => {
      if (pressed) return;
      if (!el.isConnected) return end();
      pressed = true;
      el.addEventListener('touchmove', refuse, { signal, passive: false });
      onPress(el, at);
    };
    const answer = window.setTimeout(() => el.setAttribute('data-held', ''), ANSWER_MS);
    const hold = window.setTimeout(press, HOLD_MS);

    const move = ({ touches }: globalThis.TouchEvent) => {
      const now = touches[0];
      if (pressed) return;
      if (!now || touches.length > 1 || Math.hypot(now.clientX - at.x, now.clientY - at.y) > STILL) end();
    };
    const lift = (last: globalThis.TouchEvent) => {
      if (pressed) refuse(last);
      end();
    };
    const scroll = () => {
      if (!pressed) end();
    };
    // Android has a long press of its own, which can come before the timer.
    const ownMenu = (own: Event) => {
      own.preventDefault();
      own.stopPropagation();
      press();
    };
    el.addEventListener('touchmove', move, { signal, passive: true });
    el.addEventListener('touchend', lift, { signal, passive: false });
    el.addEventListener('touchcancel', end, { signal });
    window.addEventListener('scroll', scroll, { signal, capture: true });
    window.addEventListener('contextmenu', ownMenu, { signal, capture: true });
  };
  return { 'data-still-press': '', onTouchStart };
}
