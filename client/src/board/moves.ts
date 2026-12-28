import type { QueryClient } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';
import type { Board, MovedTicket, TicketMove } from '../../../shared/types';
import type { Call } from '../request';
import { useSpace } from '../space';
import { toast } from '../ui/Toast';
import { gliding } from './glide';
import { find, type Place, put } from './places';

/** A move this app made. It stands until the board that comes from the server has the ticket at `rev` or later. */
type Move = { team: string; level: string; place: Place; rev: number | null };

export function withMoves(board: Board, made: ReadonlyMap<number, Move>): Board {
  let now = board;
  for (const [id, { team, level, place, rev }] of made) {
    if (team !== board.team || level !== board.level) continue;
    const card = find(board.columns, id)?.card;
    if (card && (rev === null || card.rev < rev)) now = put(now, id, place);
  }
  return now;
}

const nameOf = (board: Board, { column, done }: Place) => {
  const found = board.columns.find((c) => c.id === column);
  return found?.split ? `${found.name} · ${done ? 'Done' : 'Doing'}` : (found?.name ?? '');
};

export type Moves = ReturnType<typeof createMoves>;

/** The moves made in one space, which has the only tickets with these numbers. */
export function createMoves(call: Call, queryClient: QueryClient) {
  let moves: ReadonlyMap<number, Move> = new Map();
  const sent = new Map<number, Promise<MovedTicket | null>>();
  const listeners = new Set<() => void>();

  function set(id: number, move: Move | null) {
    const next = new Map(moves);
    if (move) next.set(id, move);
    else next.delete(id);
    moves = next;
    gliding(() => {
      for (const fn of listeners) fn();
    });
  }

  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  async function send(
    board: Board,
    id: number,
    place: Place,
    known: number,
    between: MovedTicket['from'] = { after: place.after, before: place.before },
  ): Promise<MovedTicket | null> {
    const { team, level } = board;
    const mine: Move = { team, level, place, rev: null };
    const earlier = sent.get(id);
    set(id, mine);
    const isLatest = () => moves.get(id) === mine;
    const job = (async () => {
      const rev = earlier ? (await earlier)?.rev : known;
      if (rev === undefined) {
        if (isLatest()) set(id, null);
        return null;
      }
      try {
        const body: TicketMove = { team, level, ...place, ...between, rev };
        const moved = await call<MovedTicket>('POST', `/tickets/${id}/move`, body);
        if (isLatest())
          set(id, {
            ...mine,
            rev: moved.rev,
            ...(moved.unordered !== null && { place: { ...place, after: null, before: null } }),
          });
        if (moved.unordered !== null) toast.error(moved.unordered);
        return moved.unordered === null ? moved : null;
      } catch (e) {
        if (isLatest()) set(id, null);
        toast.error((e as Error).message);
        return null;
      }
    })();
    sent.set(id, job);
    const moved = await job;
    if (sent.get(id) === job) sent.delete(id);
    queryClient.invalidateQueries({ queryKey: ['board'] });
    queryClient.invalidateQueries({ queryKey: ['ticket', id] });
    return moved;
  }

  async function moveTicket(board: Board, id: number, place: Place) {
    const from = find(board.columns, id);
    if (!from) return;
    const made = moves.get(id);
    const known = Math.max(from.card.rev, made?.rev ?? 0);
    toast.dismiss();
    const moved = await send(board, id, place, known);
    if (!moved) return;
    const back = () => {
      toast.dismiss();
      send(put(board, id, place), id, from.place, moved.rev, moved.from).then((undone) => {
        if (undone) toast.success(`Moved back to ${nameOf(board, from.place)}`);
      });
    };
    toast.success(`Moved to ${nameOf(board, place)}`, { label: 'Undo', onSelect: back });
  }

  return { subscribe, made: () => moves, moveTicket };
}

export function useMoved(board: Board | undefined): Board | undefined {
  const { moves } = useSpace();
  const made = useSyncExternalStore(moves.subscribe, moves.made);
  return useMemo(() => board && withMoves(board, made), [board, made]);
}
