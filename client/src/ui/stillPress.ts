import type { TouchEvent } from 'react';

const HOLD_MS = 500;
const ANSWER_MS = 100;
const STILL = 10;

export type Point = { x: number; y: number };
type Finger = Pick<Touch, 'clientX' | 'clientY'>;

const pointOf = ({ clientX, clientY }: Finger): Point => ({ x: clientX, y: clientY });

/** Calls back when the finger that came down rests on the element. Lifting it then does nothing else. */
export function watchPress(el: HTMLElement, finger: Finger, holdMs: number, onPress: (at: Point) => void) {
  const from = pointOf(finger);
  const watching = new AbortController();
  const { signal } = watching;
  let at = from;
  let pressed = false;

  const end = () => {
    window.clearTimeout(hold);
    watching.abort();
  };
  const giveUp = () => {
    if (!pressed) end();
  };
  const refuse = (next: globalThis.TouchEvent) => {
    if (next.cancelable) next.preventDefault();
  };
  const press = () => {
    if (pressed) return;
    if (!el.isConnected) return end();
    pressed = true;
    el.addEventListener('touchmove', refuse, { signal, passive: false });
    onPress(at);
  };
  const hold = window.setTimeout(press, holdMs);

  const move = ({ touches }: globalThis.TouchEvent) => {
    const now = touches[0];
    if (pressed) return;
    if (!now || touches.length > 1) return end();
    at = pointOf(now);
    if (Math.hypot(at.x - from.x, at.y - from.y) > STILL) end();
  };
  const lift = (last: globalThis.TouchEvent) => {
    if (pressed) refuse(last);
    end();
  };
  const scroll = (e: Event) => {
    if ((e.target as Node).contains(el)) giveUp();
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
  return { giveUp, signal };
}

export function stillPress<T extends HTMLElement>(onPress: (el: T, at: Point) => void) {
  const onTouchStart = (e: TouchEvent<T>) => {
    const el = e.currentTarget;
    const finger = e.touches[0];
    if (!finger || e.touches.length > 1) return;
    const { signal } = watchPress(el, finger, HOLD_MS, (at) => onPress(el, at));
    const answer = window.setTimeout(() => el.setAttribute('data-held', ''), ANSWER_MS);
    signal.addEventListener('abort', () => {
      window.clearTimeout(answer);
      el.removeAttribute('data-held');
    });
  };
  return { 'data-still-press': '', onTouchStart };
}
