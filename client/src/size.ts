export const SIZES = [75, 85, 100, 115, 130];
const USUAL = 100;
const HOLD_MS = 500;

let percent = USUAL;

export const rem = (px: number) => `${px / 16}rem`;
/** What `px` at the usual size comes to at the chosen one. */
export const scaled = (px: number) => (px * percent) / 100;

export function applySize(next: number) {
  percent = SIZES.includes(next) ? next : USUAL;
  document.documentElement.style.fontSize = `${(16 * percent) / 100}px`;
}

type Hold = () => void;

const isStuck = (el: Element) => {
  const { position, top } = getComputedStyle(el);
  return (position === 'sticky' && top !== 'auto') || position === 'absolute' || position === 'fixed';
};

/** The smallest thing at the top edge of the scroller. */
function firstShown(scroller: Element, edge: number): Element | null {
  let found: Element | null = null;
  let within: Element | undefined = scroller;
  while (within) {
    within = [...within.children].find((el) => {
      const { bottom, height } = el.getBoundingClientRect();
      return height > 0 && bottom > edge && !isStuck(el);
    });
    if (within) found = within;
    if (within && within.getBoundingClientRect().top >= edge) break;
  }
  return found;
}

function holdDown(scroller: Element): Hold | null {
  if (scroller.scrollTop <= 0) return null;
  if (scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1) {
    return () => {
      scroller.scrollTop = scroller.scrollHeight;
    };
  }
  const edge = () => scroller.getBoundingClientRect().top + scroller.clientTop;
  const shown = firstShown(scroller, edge());
  if (!shown) return null;
  const from = shown.getBoundingClientRect();
  const passed = (edge() - from.top) / from.height;
  return () => {
    if (!shown.isConnected) return;
    const { top, height } = shown.getBoundingClientRect();
    const by = top + passed * height - edge();
    if (Math.abs(by) >= 1) scroller.scrollTop += by;
  };
}

function holdAcross(scroller: Element): Hold | null {
  if (scroller.scrollLeft <= 0) return null;
  const middleOf = (el: Element) => {
    const { left, width } = el.getBoundingClientRect();
    return left + width / 2;
  };
  if (getComputedStyle(scroller).scrollSnapType !== 'none') {
    const away = (el: Element) => Math.abs(middleOf(el) - middleOf(scroller));
    const shown = [...scroller.children].sort((a, b) => away(a) - away(b))[0];
    return () => {
      const by = shown ? middleOf(shown) - middleOf(scroller) : 0;
      if (Math.abs(by) >= 1) scroller.scrollLeft += by;
    };
  }
  const share = scroller.scrollLeft / percent;
  return () => {
    scroller.scrollLeft = share * percent;
  };
}

let round = 0;

/** Makes a change to the size, and keeps what is at the edge of everything that scrolls where it is. */
export function keepingPlaces(change: () => void) {
  const holds = [...document.querySelectorAll('#root :not([role="tablist"])')].flatMap((el) => {
    if (el.scrollTop <= 0 && el.scrollLeft <= 0) return [];
    return [holdDown(el), holdAcross(el)].filter((hold) => hold !== null);
  });
  change();
  const mine = ++round;
  const until = performance.now() + HOLD_MS;
  const hold = () => {
    if (mine !== round) return;
    for (const again of holds) again();
    // Lines that come into reach are only drawn, and wrapped, some frames later.
    if (performance.now() < until) requestAnimationFrame(hold);
  };
  hold();
}
