import { AlertFillIcon, ChevronDownIcon, PlusIcon } from '@primer/octicons-react';
import { type MouseEvent, useEffect, useSyncExternalStore } from 'react';
import type { Space } from '../../shared/types';
import { AddSpace } from './dialogs/AddSpace';
import { useEntrance } from './entrance';
import { rem } from './size';
import { useSpace } from './space';
import { spaceClient } from './spaces';
import { usePhone, useTouch } from './ui/hooks';
import { type MenuItem, openMenu } from './ui/Menu';

const LAST_KEY = 9;

export const showSpace = (space: Pick<Space, 'id' | 'home'>) => spaceClient(space).navigation.show();

function lettersOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters =
    words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]) : [...(words[0] ?? '')].slice(0, 2);
  return letters.join('').toUpperCase();
}

export function SpaceTile({ space, size = 20 }: { space: Pick<Space, 'name' | 'hue'>; size?: number }) {
  const box = { width: rem(size), height: rem(size), fontSize: rem(size * 0.44) };
  return (
    <span
      className="space-tile"
      style={{ ...box, '--hue': space.hue } as React.CSSProperties}
      aria-hidden="true"
    >
      {lettersOf(space.name)}
    </span>
  );
}

function useDigits(spaces: Space[]) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
      if (document.querySelector('dialog.sheet[open]')) return;
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      const space = spaces[Number(e.key) - 1];
      if (!space) return;
      e.preventDefault();
      showSpace(space);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [spaces]);
}

let adding = false;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
function setAdding(next: boolean) {
  adding = next;
  for (const fn of listeners) fn();
}

/** What belongs to switching and must stay when the space on screen is replaced. */
export function Switching({ spaces }: { spaces: Space[] }) {
  useDigits(spaces);
  return useSyncExternalStore(subscribe, () => adding) && <AddSpace onClose={() => setAdding(false)} />;
}

type SwitchProps = { place: 'toolbar' | 'tab-bar' | 'nav-bar' };

/** The space on screen and the way to the others, once there are others. */
export function SpaceSwitch({ place }: SwitchProps) {
  const { id } = useSpace();
  const phone = usePhone();
  const touch = useTouch();
  const { spaces = [], manages = false } = useEntrance().data ?? {};
  const current = spaces.find((s) => s.id === id);
  if (!current || spaces.length < 2) return null;
  const waiting = spaces.reduce((n, s) => (s === current ? n : n + s.waiting), 0);
  const items: MenuItem[] = [
    ...spaces.map((space, i) => ({
      key: space.id,
      label: space.label,
      icon: <SpaceTile space={space} size={phone ? 28 : 20} />,
      checked: space === current,
      end: (
        <>
          {space.azure === 'expired' && <AlertFillIcon className="tone-warn" aria-label="Sign-in expired" />}
          {space !== current && space.waiting > 0 && <span className="count">{space.waiting}</span>}
          {!touch && i < LAST_KEY && <kbd>{i + 1}</kbd>}
        </>
      ),
      onSelect: () => showSpace(space),
    })),
    ...(manages
      ? (['divider', { label: 'Add space', icon: <PlusIcon />, onSelect: () => setAdding(true) }] as const)
      : []),
  ];
  return (
    <button
      type="button"
      className={{ toolbar: 'toolbar-button pick', 'tab-bar': undefined, 'nav-bar': 'icon-button' }[place]}
      aria-label={`Space: ${current.label}`}
      aria-haspopup="menu"
      onClick={(e: MouseEvent<HTMLElement>) => openMenu('Spaces', items, e.currentTarget)}
    >
      <SpaceTile space={current} size={phone ? 24 : 18} />
      {place !== 'nav-bar' && (
        <span className="ellipsis">{place === 'toolbar' ? current.label : current.name}</span>
      )}
      {waiting > 0 && <span className="count">{waiting}</span>}
      {!phone && <ChevronDownIcon size={12} />}
    </button>
  );
}
