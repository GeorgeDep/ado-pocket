import { type RefObject, useLayoutEffect, useRef } from 'react';

type Item = { el: Element; mark: string | null };
type Held = Item & { top: number; bottom: number };

/**
 * Keeps what someone reads or writes in the timeline where it is on screen while something around it comes, goes or
 * changes its height, which Safari does not do by itself. At the very top only a field is held, so news shows there.
 * The function it returns tells whether someone is in the middle of the timeline. Another `size` starts it afresh,
 * because `keepingPlaces` holds what is on screen then.
 */
export function useStill(root: RefObject<HTMLElement | null>, on: boolean, size: number) {
  const reading = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    const content = root.current;
    const timeline = content?.querySelector('.timeline');
    const scroller = content?.closest<HTMLElement>('.scroll');
    if (!on || !content || !timeline || !scroller) return;
    let held: Held | null = null;
    let pressed: Item | null = null;
    let touched = false;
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
      return { ...item, top, bottom };
    };
    const find = (): Held | null => {
      const view = scroller.getBoundingClientRect();
      const field = document.activeElement;
      if (field instanceof HTMLTextAreaElement && timeline.contains(field)) {
        const { top, bottom } = field.getBoundingClientRect();
        if (bottom > view.top && top < view.bottom) return hold({ el: field, mark: null });
      }
      if (scroller.scrollTop <= 0) return null;
      const last = pressed && elementOf(pressed);
      const used = last && hold(itemOf(last));
      if (used && used.bottom > view.top && used.top < view.bottom) return used;
      const middle = (view.top + view.bottom) / 2;
      if (timeline.getBoundingClientRect().top > middle) return null;
      const shown = [...timeline.children].find((el) => el.getBoundingClientRect().bottom > middle);
      return shown ? hold(itemOf(shown)) : null;
    };
    const keep = () => {
      const turned = scroller.clientWidth !== width;
      width = scroller.clientWidth;
      const el = held && elementOf(held);
      if (held && el && !turned) {
        const { top, bottom } = el.getBoundingClientRect();
        const cut = held.top < scroller.getBoundingClientRect().top;
        const by = cut && bottom - top < held.bottom - held.top ? bottom - held.bottom : top - held.top;
        if (Math.abs(by) >= 1) scroller.scrollTop += by;
      }
      held = find();
    };

    reading.current = () => touched || scroller.scrollTop > 0;
    const observer = new ResizeObserver(keep);
    for (const part of content.children) observer.observe(part);
    const quiet = new AbortController();
    const { signal } = quiet;
    const onScroll = () => {
      if (scroller.scrollTop <= 0) touched = false;
      held = find();
    };
    const onPress = (e: Event) => {
      const item = [...timeline.children].find((el) => el.contains(e.target as Node));
      touched = true;
      pressed = item ? itemOf(item) : null;
      held = find();
    };
    const letGo = () => {
      pressed = null;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true, signal });
    for (const type of ['wheel', 'touchmove'])
      scroller.addEventListener(type, letGo, { passive: true, signal });
    for (const type of ['pointerdown', 'focusin']) timeline.addEventListener(type, onPress, { signal });
    return () => {
      reading.current = () => false;
      quiet.abort();
      observer.disconnect();
    };
  }, [root, on, size]);
  return reading;
}
