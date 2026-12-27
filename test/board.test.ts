import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import type { Board, BoardColumn, Team, Ticket } from '../shared/types';
import { ado } from './env';
import { ana, me } from './fake-ado';
import { PAYMENTS, PLATFORM, STOREFRONT } from './fake-boards';
import { harness } from './harness';

const { cookie, request, close } = harness('board-data');
const { boards } = ado;

afterAll(close);
const refresh = () =>
  request('/api/refresh', { method: 'POST', headers: { cookie, origin: 'http://localhost:9999' } });
beforeEach(async () => {
  boards.state.access = 'full';
  await refresh();
  boards.state.asked.length = 0;
});
afterEach(() => {
  boards.state.access = 'full';
});

async function ok<T>(path: string): Promise<T> {
  const res = await request(`/api${path}`, { headers: { cookie } });
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const board = (team = STOREFRONT, level = 'Stories') =>
  ok<Board>(`/board?${new URLSearchParams({ team, level })}`);
const column = (b: Board, name: string) => b.columns.find((c) => c.name === name) as BoardColumn;
const ids = (c: BoardColumn) => c.groups.flatMap((g) => g.cards.map((card) => card.id));

test('lists the teams, and the levels their team shows', async () => {
  expect((await ok<Team[]>('/boards')).map((t) => t.name)).toEqual(['Checkout', 'Payments', 'Platform']);
  expect((await board()).levels).toEqual(['Stories', 'Features']);
  expect((await board(STOREFRONT, 'Gone')).level).toBe('Stories');
  expect((await board('gone')).team).toBe(STOREFRONT);
});

test('puts tickets in the columns of the team, not those of their states', async () => {
  const b = await board();
  expect(b.columns.map((c) => c.name)).toEqual([
    'New',
    'Ready',
    'In progress',
    'Review',
    'Testing',
    'Closed',
  ]);
  expect(ids(column(b, 'Ready'))).toEqual([4325, 4326, 4327]);
  expect(column(b, 'In progress').groups.map((g) => [g.name, g.cards.map((c) => c.id)])).toEqual([
    ['Default lane · Doing', [4321, 4322, 4350]],
    ['Default lane · Done', [4323]],
    ['Expedite · Doing', [4318]],
  ]);
  expect(column(b, 'Review').groups.map((g) => g.name)).toEqual(['Doing', 'Done']);
  expect(column(b, 'New').groups.map((g) => g.name)).toEqual(['']);
  expect(column(b, 'Ready').groups[0]?.cards[1]).toEqual({
    id: 4326,
    title: 'Explain why a voucher was refused',
    type: { name: 'User Story', icon: 'book', color: '#009ccc' },
    assignee: null,
  });
  expect(column(b, 'Ready').groups[0]?.cards[2]?.type).toEqual({
    name: 'Investigation',
    icon: 'ticket',
    color: '#339947',
  });
});

test('a ticket on two boards has the column of each', async () => {
  expect(ids(column(await board(PAYMENTS), 'Doing'))).toEqual([4322]);
  expect(ids(column(await board(STOREFRONT), 'In progress'))).toContain(4322);
  expect((await ok<Ticket>(`/tickets/4322?team=${PAYMENTS}`)).column).toBe('Doing');
  expect((await ok<Ticket>(`/tickets/4322?team=${STOREFRONT}`)).column).toBe('In progress · Doing');
});

test('shows a board of twenty columns, most of them empty', async () => {
  const b = await board(PLATFORM);
  expect(b.columns).toHaveLength(20);
  expect(b.columns.filter((c) => ids(c).length > 0).map((c) => c.name)).toEqual([
    'Ready',
    'Build',
    'Waiting for the release window',
  ]);
});

test('loads only the recent tickets of the last column, and those of the person', async () => {
  const closed = column(await board(), 'Closed');
  expect(closed.more).toBe(true);
  expect(ids(closed)).toHaveLength(51);
  expect(ids(closed)[0]).toBe(4100);
  expect(ids(closed)).toContain(3980);
  expect(ids(closed)).not.toContain(3000);
  expect(column(await board(), 'Testing').more).toBe(false);
});

test('asks Azure DevOps once for people who look at the same board', async () => {
  await Promise.all([board(), board()]);
  const asked = [...boards.state.asked];
  await board();
  expect(boards.state.asked).toEqual(asked);
  expect(asked.filter((a) => a.endsWith('/wiql'))).toHaveLength(3);
});

test('there is no board without access to boards, and the sign-in stays valid', async () => {
  for (const access of ['refused', 'off'] as const) {
    boards.state.access = access;
    await refresh();
    expect(await ok<Team[]>('/boards')).toEqual([]);
    expect((await request('/api/board', { headers: { cookie } })).status).toBe(404);
  }
  expect(await ok<{ azure: string }>('/session')).toMatchObject({ azure: 'ok' });
});

test('describes a ticket in full', async () => {
  const t = await ok<Ticket>('/tickets/4321');
  expect(t).toMatchObject({
    title: 'Keep the basket when a shopper signs in halfway through the checkout',
    state: { name: 'Active', color: '#007acc' },
    assignee: { id: me.id, name: 'Sam Reid' },
    parent: { id: 4211, type: { icon: 'trophy' } },
    children: [{ id: 4340 }, { id: 4341 }, { id: 4342 }],
    prs: [
      { id: 101, status: 'active', url: null },
      { id: 90, status: 'completed', url: null },
    ],
    mentions: { [ana.id]: 'Ana Torres' },
  });
  expect(t.texts.map((x) => x.name)).toEqual(['Description', 'Acceptance criteria']);
  expect(t.comments.map((c) => c.author.name)).toEqual(['Ana Torres', 'Sam Reid', 'Priya Shah']);
  expect(t.comments[0]?.content).toBe('**@Sam Reid** does this include the wish list?');
  expect((await ok<Ticket>('/tickets/4318')).texts.map((x) => x.name)).toEqual(['Repro steps']);
  expect((await request('/api/tickets/1', { headers: { cookie } })).status).toBe(404);
});

test('a ticket opens whatever it links to', async () => {
  boards.add({ id: 4401, type: 'Bug', title: 'Under a hidden one', state: 'New', parent: 9001 });
  expect((await ok<Ticket>('/tickets/4401')).parent).toBeNull();
  boards.tickets.delete(4401);
  expect(await ok<Ticket>('/tickets/4322')).toMatchObject({
    title: 'Pay with a saved card',
    parent: { id: 4210 },
    children: [],
    prs: [],
  });
  expect(await ok<{ azure: string }>('/session')).toMatchObject({ azure: 'ok' });
});

test('ticket pictures open, and nothing else of a ticket does', async () => {
  const text = (await ok<Ticket>('/tickets/4321')).texts[0]?.content ?? '';
  const [, picture = ''] = /!\[Basket on a phone\]\(([^)]+)\)/.exec(text) ?? [];
  const open = (url: string) =>
    request(`/api/attachment?${new URLSearchParams({ url })}`, { headers: { cookie } });
  const res = await open(picture);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/svg+xml');
  expect(res.headers.get('content-security-policy')).toContain('sandbox');
  expect((await open(`${ado.url}/_apis/wit/workitems/4321`)).status).toBe(400);
  expect((await open(picture.replace(/^http:\/\/[^/]+/, 'https://evil.example'))).status).toBe(400);
});

test('tickets written as HTML read as Markdown, without what could run', async () => {
  boards.add({
    id: 4400,
    type: 'Bug',
    title: 'Hostile',
    state: 'New',
    description: [
      '<script>alert(1)</script><style>p{}</style><iframe src="https://evil.example"></iframe>',
      '<p onclick="alert(1)">Fine<b> bold </b>text</p><div>&lt;img src=x onerror=alert(1)&gt;</div>',
      '<table><tr><td><b>A</b></td><td>B</td></tr><tr><td><div>1</div><div>2 | 3</div></td><td>4</td></tr></table>',
    ].join(''),
    repro: '<div><br></div>',
  });
  const { texts } = await ok<Ticket>('/tickets/4400');
  boards.tickets.delete(4400);
  expect(texts).toEqual([
    {
      name: 'Description',
      content: [
        'Fine **bold** text',
        '',
        '\\<img src=x onerror=alert(1)>',
        '',
        '| **A**       | B |',
        '| ----------- | - |',
        '| 1<br>2 \\| 3 | 4 |',
      ].join('\n'),
    },
  ]);
});
