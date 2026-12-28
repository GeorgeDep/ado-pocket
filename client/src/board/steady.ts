import { firstShown } from '../size';

type Held = { el: Element; passed: number; under: number };

const topOf = (el: Element) => el.getBoundingClientRect().top;

function shownIn(scroller: Element, root: Element): Held | null {
  if (scroller.scrollTop <= 0) return null;
  const el = firstShown(root, topOf(scroller));
  if (!el) return null;
  const { top, height } = el.getBoundingClientRect();
  return { el, passed: (topOf(scroller) - top) / height, under: 0 };
}

function writtenIn(talk: Element, scroller: Element): Held | null {
  const el = talk.contains(document.activeElement) && document.activeElement?.closest('.composer');
  return el ? { el, passed: 0, under: Math.max(0, topOf(el) - topOf(scroller)) } : null;
}

function show({ el, passed, under }: Held, scroller: Element) {
  if (!el.isConnected) return;
  const { top, height } = el.getBoundingClientRect();
  const most = Math.max(0, scroller.clientHeight - height);
  const by = top + passed * height - topOf(scroller) - Math.min(under, most);
  if (Math.abs(by) >= 1) scroller.scrollTop += by;
}

/**
 * Remembers what is shown of a ticket. The function it returns shows that again after the width of the panel
 * changed, also when its comments went beside the ticket or back below it.
 */
export function keepShown(pane: HTMLElement): () => void {
  const page = pane.querySelector('.scroll');
  const story = pane.querySelector('.ticket-story');
  const talk = pane.querySelector('.ticket-talk');
  if (!page || !story) return () => {};
  const beside = () => talk !== null && getComputedStyle(talk).overflowY === 'auto';
  const apart = beside();
  const writing = talk && writtenIn(talk, apart ? talk : page);
  const inStory = shownIn(page, apart ? story : page);
  const inTalk = writing ?? (talk && apart ? shownIn(talk, talk) : null);
  const latest = writing ?? inStory ?? inTalk;
  return () => {
    if (!beside()) {
      if (latest) show(latest, page);
      return;
    }
    for (const held of [inStory, inTalk]) if (held) show(held, talk?.contains(held.el) ? talk : page);
  };
}
