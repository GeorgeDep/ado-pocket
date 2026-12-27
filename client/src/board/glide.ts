import { flushSync } from 'react-dom';

const GLIDE_MS = 240;
const LATE_MS = 400;
const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

export const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const shown = () => [
  ...document.querySelectorAll<HTMLElement>('.board-columns li[data-ticket]:not([data-away])'),
];
const inWindow = (r: DOMRect) =>
  r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
const visible = (li: HTMLElement, r: DOMRect) => {
  const column = li.closest('.scroll')?.getBoundingClientRect();
  return inWindow(r) && column !== undefined && r.bottom > column.top && r.top < column.bottom;
};

export function airborne(card: HTMLElement, at: DOMRect): HTMLElement {
  const air = document.createElement('div');
  air.className = 'card-air';
  air.setAttribute('aria-hidden', 'true');
  Object.assign(air.style, {
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
  });
  const copy = card.cloneNode(true) as HTMLElement;
  copy.removeAttribute('href');
  air.append(copy);
  document.body.append(air);
  return air;
}

/** Safari can end an animation without saying so, and the board must not wait for it. */
export function whenOver(flight: Animation, durationMs: number, done: () => void) {
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    window.clearTimeout(late);
    done();
  };
  const late = window.setTimeout(end, durationMs + LATE_MS);
  flight.onfinish = end;
}

type Except = { carried?: number; settle?: () => void };

/**
 * Makes a change to the board, and lets every card on screen glide from where it was to where it is then.
 * `settle` can still scroll before the cards are looked up in their new places.
 */
export function gliding(change: () => void, { carried, settle }: Except = {}) {
  if (still()) {
    flushSync(change);
    settle?.();
    return;
  }
  const before = new Map(
    shown().map((li) => [
      li.dataset.ticket,
      { rect: li.getBoundingClientRect(), column: li.closest('.scroll') },
    ]),
  );
  flushSync(change);
  settle?.();
  const cards = shown();
  for (const li of cards) for (const running of li.getAnimations()) running.cancel();
  const moves = cards.flatMap((li) => {
    const from = before.get(li.dataset.ticket);
    const to = li.getBoundingClientRect();
    if (!from || Number(li.dataset.ticket) === carried) return [];
    if (!visible(li, to) && !inWindow(from.rect)) return [];
    const [x, y] = [from.rect.left - to.left, from.rect.top - to.top];
    return Math.abs(x) + Math.abs(y) < 0.5
      ? []
      : [{ li, to, x, y, stays: from.column === li.closest('.scroll') }];
  });
  for (const { li, to, x, y, stays } of moves) {
    const path = [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }];
    const timing = { duration: GLIDE_MS, easing: EASE };
    if (stays) {
      li.animate(path, timing);
      continue;
    }
    const card = li.firstElementChild as HTMLElement;
    const air = airborne(card, to);
    li.style.visibility = 'hidden';
    whenOver(air.animate(path, timing), GLIDE_MS, () => {
      li.style.visibility = '';
      air.remove();
    });
  }
}
