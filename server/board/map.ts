import type { Board, Card, CardGroup, Person, TicketIcon, TicketRef, TicketType } from '../../shared/types';
import { person } from '../ado/map';
import type { RawIdentity } from '../ado/raw';
import type { RawAreas, RawBoard, RawColumn, RawItemType, RawWorkItem } from './ado';

export const RECENT_DAYS = 183;
const NEUTRAL = '#6e7781';
const NO_LANE = '00000000-0000-0000-0000-000000000000';

const ICONS: Record<string, TicketIcon> = {
  icon_book: 'book',
  icon_insect: 'bug',
  icon_crown: 'milestone',
  icon_trophy: 'trophy',
  icon_clipboard: 'task',
  icon_check_box: 'task',
  icon_list: 'task',
  icon_test_plan: 'flask',
  icon_test_suite: 'flask',
  icon_test_case: 'flask',
  icon_test_step: 'flask',
  icon_test_parameter: 'flask',
  icon_test_beaker: 'flask',
  icon_chat_bubble: 'comment',
  icon_review: 'comment',
  icon_response: 'comment',
  icon_flame: 'flame',
  icon_traffic_cone: 'alert',
  icon_clipboard_issue: 'alert',
  icon_star: 'star',
  icon_gear: 'gear',
};

export type Types = Map<string, RawItemType>;

const color = (value: string | undefined) =>
  value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : NEUTRAL;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const isIdentity = (value: unknown): value is RawIdentity =>
  typeof value === 'object' && value !== null && 'id' in value && 'displayName' in value;

export const assignee = (item: RawWorkItem): Person | null => {
  const value = item.fields['System.AssignedTo'];
  return isIdentity(value) ? person(value) : null;
};
export function ticketType(name: string, types: Types): TicketType {
  const known = types.get(name);
  return { name, icon: ICONS[known?.icon?.id ?? ''] ?? 'ticket', color: color(known?.color) };
}
export function ticketRef(item: RawWorkItem, types: Types): TicketRef {
  const type = text(item.fields['System.WorkItemType']);
  const state = text(item.fields['System.State']);
  return {
    id: item.id,
    title: text(item.fields['System.Title']),
    type: ticketType(type, types),
    state: {
      name: state,
      color: color(types.get(type)?.states?.find((s) => s.name === state)?.color),
    },
  };
}
export const field = (item: RawWorkItem, name: string) => text(item.fields[name]);

const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

function inAreas({ field: { referenceName }, values }: RawAreas) {
  const parts = values.map(
    (a) => `[${referenceName}] ${a.includeChildren ? 'UNDER' : '='} ${quoted(a.value)}`,
  );
  return `(${parts.join(' OR ')})`;
}

type Phase = RawColumn['columnType'];

/** A state that columns of several phases share belongs to the middle of the board, which is loaded in full. */
function statesOf(board: RawBoard, phase: Phase): Map<string, Set<string>> {
  const states = new Map<string, Set<string>>();
  for (const column of board.columns) {
    if (column.columnType !== phase) continue;
    for (const [type, state] of Object.entries(column.stateMappings))
      states.set(type, (states.get(type) ?? new Set()).add(state));
  }
  if (phase === 'inProgress') return states;
  for (const [type, middle] of statesOf(board, 'inProgress'))
    for (const state of middle) states.get(type)?.delete(state);
  return states;
}

function inStates(board: RawBoard, phase: Phase) {
  const parts = [...statesOf(board, phase)]
    .filter(([, states]) => states.size > 0)
    .map(
      ([type, states]) =>
        `([System.WorkItemType] = ${quoted(type)} AND [System.State] IN (${[...states].map(quoted).join(', ')}))`,
    );
  return parts.length > 0 ? `(${parts.join(' OR ')})` : null;
}

export function boardQuery(
  board: RawBoard,
  areas: RawAreas,
  phase: Phase,
  { order, mine = false }: { order: string | null; mine?: boolean },
): string | null {
  const states = inStates(board, phase);
  if (!states || areas.values.length === 0) return null;
  const done = phase === 'outgoing';
  const where = [
    '[System.TeamProject] = @project',
    inAreas(areas),
    states,
    ...(done ? [`[System.ChangedDate] >= @today - ${RECENT_DAYS}`] : []),
    ...(mine ? ['[System.AssignedTo] = @me'] : []),
  ];
  const by = done ? '[System.ChangedDate] DESC' : order ? `[${order}] ASC` : '[System.Id] ASC';
  return `SELECT [System.Id] FROM WorkItems WHERE ${where.join(' AND ')} ORDER BY ${by}`;
}

export const boardFields = (board: RawBoard, order: string | null) => [
  'System.Title',
  'System.WorkItemType',
  'System.State',
  'System.AssignedTo',
  'System.ChangedDate',
  board.fields.columnField.referenceName,
  board.fields.rowField.referenceName,
  board.fields.doneField.referenceName,
  ...(order ? [order] : []),
];

type Place = { column: RawColumn; lane: string; done: boolean };

export function placeOf(item: RawWorkItem, board: RawBoard): Place | null {
  const { columnField, rowField, doneField } = board.fields;
  const name = item.fields[columnField.referenceName];
  const column = board.columns.find((c) => c.name === name);
  if (!column) return null;
  return {
    column,
    lane: field(item, rowField.referenceName),
    done: item.fields[doneField.referenceName] === true,
  };
}

function placeByState(item: RawWorkItem, board: RawBoard): Place | null {
  const type = field(item, 'System.WorkItemType');
  const state = field(item, 'System.State');
  const column = board.columns.find((c) => c.stateMappings[type] === state);
  return column ? { column, lane: '', done: false } : null;
}

const half = (place: Place) => (place.done ? 'Done' : 'Doing');

export function placeName(place: Place): string {
  return place.column.isSplit ? `${place.column.name} · ${half(place)}` : place.column.name;
}

function byOrder(order: string | null) {
  const rank = (item: RawWorkItem) =>
    order && typeof item.fields[order] === 'number'
      ? (item.fields[order] as number)
      : Number.POSITIVE_INFINITY;
  return (a: RawWorkItem, b: RawWorkItem) => {
    const [x, y] = [rank(a), rank(b)];
    return x === y ? a.id - b.id : x - y;
  };
}
const byChange = (a: RawWorkItem, b: RawWorkItem) =>
  field(b, 'System.ChangedDate').localeCompare(field(a, 'System.ChangedDate'));

function groups(
  column: RawColumn,
  rows: NonNullable<RawBoard['rows']>,
  held: { card: Card; place: Place }[],
): CardGroup[] {
  const lanes = rows.map((r) => ({ name: r.name ?? '', shown: r.name || 'Default lane', id: r.id }));
  const unnamed = lanes.find((l) => l.id === NO_LANE) ?? lanes[0];
  const laneOf = (place: Place) => lanes.find((l) => l.name === place.lane) ?? unnamed;
  const usesLanes = held.some(({ place }) => laneOf(place) !== unnamed);
  const found = new Map<string, Card[]>();
  for (const lane of lanes.length > 0 ? lanes : [undefined]) {
    for (const part of column.isSplit ? ['Doing', 'Done'] : [null]) {
      const cards = held
        .filter(({ place }) => laneOf(place) === lane && (!part || half(place) === part))
        .map(({ card }) => card);
      const name = [usesLanes ? lane?.shown : null, part].filter(Boolean).join(' · ');
      if (cards.length > 0) found.set(name, [...(found.get(name) ?? []), ...cards]);
    }
  }
  return [...found].map(([name, cards]) => ({ name, cards }));
}

export function boardColumns(
  board: RawBoard,
  items: RawWorkItem[],
  types: Types,
  { order, more }: { order: string | null; more: Set<Phase> },
): Board['columns'] {
  // The fields of a board exist only on the tickets that are on it, unless the board has just been made.
  const placed = items.some((item) => placeOf(item, board)) ? placeOf : placeByState;
  const held = new Map<string, { item: RawWorkItem; place: Place }[]>(board.columns.map((c) => [c.id, []]));
  for (const item of items) {
    const place = placed(item, board);
    if (place) held.get(place.column.id)?.push({ item, place });
  }
  return board.columns.map((column) => ({
    id: column.id,
    name: column.name,
    more: more.has(column.columnType),
    groups: groups(
      column,
      board.rows ?? [],
      (held.get(column.id) ?? [])
        .sort((a, b) =>
          column.columnType === 'outgoing' ? byChange(a.item, b.item) : byOrder(order)(a.item, b.item),
        )
        .map(({ item, place }) => {
          const { id, title, type } = ticketRef(item, types);
          return { card: { id, title, type, assignee: assignee(item) }, place };
        }),
    ),
  }));
}
