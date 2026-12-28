import { type RefObject, useLayoutEffect, useRef } from 'react';

type Item = { el: Element; mark: string | null };
type Held = Item & { top: number; bottom: number; scrolled: number; around?: Held };
type Talk = { list: string; items: string };

const TIMELINE: Talk = { list: '.timeline', items: ':scope > *' };

/**
 * Keeps what someone reads or writes in a list of comments where it is on screen while something around it comes,
 * goes or changes its height, which Safari does not do by itself. At the very top only a field is held, so news
 * shows there. The function it returns tells whether someone is in the middle of the list, which can also scroll by
 * itself. Another `size` starts it afresh, because `keepingPlaces` holds what is on screen then.
 */
export function useStill(
  root: RefObject<HTMLElement | null>,
  on: boolean,
  size: number,
  { list, items }: Talk = TIMELINE,
) {
  const reading = useRef<() => boolean>(() => false);
  const settle = useRef(() => {});
  useLayoutEffect(() => {
    const content = root.current;
    const timeline = content?.querySelector(list);
    const page = content?.closest<HTMLElement>('.scroll');
    if (!on || !content || !timeline || !page) return;
    const scrolling = () => (getComputedStyle(timeline).overflowY === 'auto' ? timeline : page);
    const itemAt = (test: (el: Element) => boolean) => [...timeline.querySelectorAll(items)].find(test);
    let held: Held | null = null;
    let pressed: Item | null = null;
    let touched = false;
    let scroller = scrolling();
    let { clientWidth: width } = scroller;

    const itemOf = (el: Element): Item => {
      const thread = el.getAttribute('data-thread');
      return { el, mark: thread && `[data-thread="${thread}"]` };
    };
    // Folding a thread puts another element in its place.
    const elementOf = ({ el, mark }: Item) =>
      el.isConnected ? el : mark ? timeline.querySelector(mark) : null;
    const hold = (item: Item): Held => {
      const { top, bottom } = item.el.getBoundingClientRect();
      return { ...item, top, bottom, scrolled: scroller.scrollTop };
    };
    const find = (): Held | null => {
      const view = scroller.getBoundingClientRect();
      const field = document.activeElement;
      if (field instanceof HTMLTextAreaElement && timeline.contains(field)) {
        const { top, bottom } = field.getBoundingClientRect();
        if (bottom > view.top && top < view.bottom) {
          const item = itemAt((el) => el.contains(field));
          return { ...hold({ el: field, mark: null }), around: item && hold(itemOf(item)) };
        }
      }
      if (scroller.scrollTop <= 0) return null;
      const last = pressed && elementOf(pressed);
      const used = last && hold(itemOf(last));
      if (used && used.bottom > view.top && used.top < view.bottom) return used;
      const middle = (view.top + view.bottom) / 2;
      if (timeline.getBoundingClientRect().top > middle) return null;
      const shown = itemAt((el) => el.getBoundingClientRect().bottom > middle);
      return shown ? hold(itemOf(shown)) : null;
    };
    const holdNow = () => {
      held = find();
      // Chrome would make up for the same change once more.
      content.style.overflowAnchor = held ? 'none' : '';
    };
    const keep = () => {
      const now = scrolling();
      const turned = now !== scroller || now.clientWidth !== width;
      scroller = now;
      width = scroller.clientWidth;
      // A field goes away once its text is sent.
      const was = held && !elementOf(held) ? held.around : held;
      const el = was && elementOf(was);
      if (was && el && !turned) {
        const { top, bottom } = el.getBoundingClientRect();
        const cut = was.top < scroller.getBoundingClientRect().top;
        const moved = cut && bottom - top < was.bottom - was.top ? bottom - was.bottom : top - was.top;
        const by = moved + scroller.scrollTop - was.scrolled;
        if (Math.abs(by) >= 1) scroller.scrollTop += by;
      }
      holdNow();
    };

    settle.current = keep;
    reading.current = () => touched || scroller.scrollTop > 0;
    const observer = new ResizeObserver(keep);
    for (const part of [...content.children, ...timeline.children]) observer.observe(part);
    const quiet = new AbortController();
    const { signal } = quiet;
    const onScroll = () => {
      if (scroller.scrollTop <= 0) touched = false;
      keep();
    };
    const onPress = (e: Event) => {
      keep();
      const item = itemAt((el) => el.contains(e.target as Node));
      touched = true;
      pressed = item ? itemOf(item) : null;
      holdNow();
    };
    const letGo = () => {
      pressed = null;
    };
    page.addEventListener('scroll', onScroll, { capture: true, passive: true, signal });
    for (const type of ['wheel', 'touchmove']) page.addEventListener(type, letGo, { passive: true, signal });
    for (const type of ['pointerdown', 'focusin']) timeline.addEventListener(type, onPress, { signal });
    return () => {
      reading.current = () => false;
      settle.current = () => {};
      content.style.overflowAnchor = '';
      quiet.abort();
      observer.disconnect();
    };
  }, [root, on, size, list, items]);
  // Before the effects that scroll to another comment, or what came above it would move them on from there.
  useLayoutEffect(() => settle.current());
  return reading;
}
