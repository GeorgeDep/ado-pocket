import type { Card, CardGroup, Lane } from './types';

const NO_LANE = '00000000-0000-0000-0000-000000000000';

export const usualLane = <T extends Lane>(lanes: T[]): T | undefined =>
  lanes.find((l) => l.id === NO_LANE) ?? lanes[0];

export const byOrder = (a: Pick<Card, 'id' | 'order'>, b: Pick<Card, 'id' | 'order'>) => {
  const x = a.order ?? Number.POSITIVE_INFINITY;
  const y = b.order ?? Number.POSITIVE_INFINITY;
  return x === y ? a.id - b.id : x - y;
};

/** The parts of a column in the order of the board: those with cards, or `every` one. */
export function arranged(
  { split }: { split: boolean },
  lanes: Lane[],
  cardsIn: (lane: string, done: boolean) => Card[],
  every = false,
): CardGroup[] {
  const usual = usualLane(lanes);
  const parts = lanes.flatMap((lane) =>
    (split ? [false, true] : [false]).map((done) => ({ lane, done, cards: cardsIn(lane.id, done) })),
  );
  const usesLanes = parts.some((p) => p.lane !== usual && p.cards.length > 0);
  const named = (lane: Lane) => usesLanes || lane !== usual || (every && lane !== lanes[0]);
  return parts
    .filter((p) => every || p.cards.length > 0)
    .map(({ lane, done, cards }) => ({
      name: [named(lane) ? lane.name : null, split ? (done ? 'Done' : 'Doing') : null]
        .filter(Boolean)
        .join(' · '),
      lane: lane.id,
      done,
      cards,
    }));
}
