import { SearchIcon } from '@primer/octicons-react';
import { type RefObject, useEffect, useState } from 'react';
import { scaled } from '../size';
import { useTouch } from '../ui/hooks';

const LONGEST = 400;
const AWAY = 6;
const HEIGHT = 28;
const TAP_MS = 250;

type Found = { text: string; left: number; top: number };

function read(scroller: HTMLElement): Found | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const from = range.startContainer;
  const line = (from instanceof Element ? from : from.parentElement)?.closest('.ln');
  const text = selection.toString().trim();
  if (!line || !scroller.contains(line) || !text || text.length > LONGEST || /[\r\n]/.test(text)) return null;
  const edge = scroller.getBoundingClientRect();
  const box = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (box.bottom < edge.top || box.top > edge.bottom) return null;
  const below = box.bottom + AWAY;
  const height = scaled(HEIGHT);
  const top = below + height > edge.bottom ? box.top - height - AWAY : below;
  return { text, left: Math.max(box.left, edge.left + AWAY), top };
}

type Props = { scroller: RefObject<HTMLElement | null>; onSearch: (text: string) => void };

export function SelectedText({ scroller, onSearch }: Props) {
  const touch = useTouch();
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let pressed = false;
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      const next = pressed && !touch ? null : read(el);
      // Tapping the button drops the selection before the click arrives.
      if (next || !touch) setFound(next);
      else timer = window.setTimeout(() => setFound(null), TAP_MS);
    };
    const press = () => {
      pressed = true;
    };
    const release = () => {
      pressed = false;
      update();
    };
    document.addEventListener('selectionchange', update);
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', update);
      el.removeEventListener('scroll', update);
      el.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [scroller, touch]);
  if (!found) return null;
  return (
    <div
      className={touch ? 'selection-bar text' : 'text-search'}
      style={touch ? undefined : { left: found.left, top: found.top }}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className={touch ? 'button primary' : 'button'}
        onClick={() => {
          window.getSelection()?.removeAllRanges();
          setFound(null);
          onSearch(found.text);
        }}
      >
        <SearchIcon /> Search
      </button>
    </div>
  );
}
