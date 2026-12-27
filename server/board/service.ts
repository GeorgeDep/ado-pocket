import type { Board, MovedTicket, Team, Ticket, TicketMove, TicketPr, TicketRef } from '../../shared/types';
import { projectId, resolveMentions } from '../ado/api';
import { AdoError } from '../ado/client';
import { person, prAddress, shortName } from '../ado/map';
import { cached } from '../cached';
import { config } from '../config';
import { mapLimited } from '../limited';
import * as ado from './ado';
import {
  assignee,
  boardColumns,
  boardFields,
  boardQuery,
  field,
  lanesOf,
  placeName,
  placeOf,
  sprintList,
  type Types,
  ticketRef,
} from './map';
import { changesFor, neighbours, rankBetween } from './move';
import { htmlToMarkdown } from './text';

const SETUP_MS = 10 * 60_000;
const CARDS_MS = 20_000;
const LINKED_PRS = 30;
const CONCURRENCY = 6;
const IN_FULL = 1000;
const LIMITS = { incoming: 200, inProgress: IN_FULL, outgoing: 50 };
const PHASES = ['incoming', 'inProgress', 'outgoing'] as const;
const TEXTS = [
  ['Description', 'System.Description'],
  ['Repro steps', 'Microsoft.VSTS.TCM.ReproSteps'],
  ['Acceptance criteria', 'Microsoft.VSTS.Common.AcceptanceCriteria'],
] as const;
const REF_FIELDS = ['System.Title', 'System.WorkItemType', 'System.State'];
const PR_LINK =
  /^vstfs:\/\/\/Git\/PullRequestId\/([0-9a-f-]{36})(?:%2F|\/)[0-9a-f-]{36}(?:%2F|\/)(\d{1,9})$/i;

function remembered<T>(maxAgeMs: number, load: (key: string) => Promise<T>) {
  const all = new Map<string, ReturnType<typeof cached<T>>>();
  const read = (key: string) => {
    const known = all.get(key) ?? cached(maxAgeMs, () => load(key));
    all.set(key, known);
    return known();
  };
  return Object.assign(read, { forget: () => all.clear() });
}

export type Boards = ReturnType<typeof createBoards>;

export function createBoards() {
  const types = cached(SETUP_MS, async (): Promise<Types> => {
    return new Map((await ado.itemTypes()).map((t) => [t.name, t]));
  });
  const teams = cached(SETUP_MS, async (): Promise<Team[]> => {
    const [all, off] = await Promise.all([ado.teams(), ado.boardsAreOff()]);
    const [first] = all;
    if (!first || off) return [];
    try {
      await ado.boards(first.id);
    } catch (e) {
      if (ado.isRefused(e)) return [];
      throw e;
    }
    return all
      .map(({ id, name }) => ({ id, name: shortName(name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  const setup = remembered(SETUP_MS, async (team: string) => {
    const [levels, backlogs, areas] = await Promise.all([
      ado.boards(team),
      ado.backlogs(team),
      ado.areas(team),
    ]);
    const hidden = new Set(
      [backlogs.requirementBacklog, ...backlogs.portfolioBacklogs]
        .filter((b) => backlogs.hiddenBacklogs?.includes(b.id))
        .map((b) => b.name),
    );
    const shown = levels.filter((l) => !hidden.has(l.name));
    const usual = shown.find((l) => l.name === backlogs.requirementBacklog.name) ?? shown[0];
    return { levels: shown, usual, areas, order: backlogs.backlogFields.typeFields.Order ?? null };
  });
  const layout = remembered(SETUP_MS, (key) => {
    const [team = '', id = ''] = key.split('/');
    return ado.board(team, id);
  });
  let mayChange: { at: number; answer: Promise<boolean> } | null = null;
  const canWrite = (item: ado.RawWorkItem) => {
    if (!mayChange || Date.now() - mayChange.at > SETUP_MS)
      mayChange = { at: Date.now(), answer: ado.mayChange(item) };
    return mayChange.answer;
  };
  const sprints = remembered(CARDS_MS, async (team: string) => sprintList(await ado.sprints(team)));
  const lastSprints = new Map<string, ReturnType<typeof sprintList>>();
  const sprintsOf = async (team: string) => {
    try {
      lastSprints.set(team, await sprints(team));
    } catch (e) {
      console.error('Could not read the sprints:', (e as Error).message);
    }
    return lastSprints.get(team) ?? [];
  };
  const cards = remembered(CARDS_MS, async (key): Promise<Omit<Board, 'sprints'>> => {
    const [team = '', id = '', sprint = ''] = key.split('/');
    const [{ levels, areas, order }, board, known] = await Promise.all([
      setup(team),
      layout(`${team}/${id}`),
      types(),
    ]);
    const more = new Set<(typeof PHASES)[number]>();
    const found = await Promise.all(
      PHASES.map(async (phase) => {
        const wiql = boardQuery(board, areas, phase, { order, sprint });
        if (!wiql) return [];
        const limit = sprint ? IN_FULL : LIMITS[phase];
        const ids = await ado.query(wiql, limit + 1);
        if (ids.length <= limit) return ids;
        more.add(phase);
        const mine = boardQuery(board, areas, phase, { order, sprint, mine: true });
        return [...ids.slice(0, limit), ...(mine ? await ado.query(mine, limit) : [])];
      }),
    );
    const items = await ado.items([...new Set(found.flat())], boardFields(board, order));
    return {
      team,
      level: board.name,
      levels: levels.map((l) => l.name),
      lanes: lanesOf(board).map(({ id, name }) => ({ id, name })),
      canMove: board.canEdit === true && items[0] !== undefined && (await canWrite(items[0])),
      columns: boardColumns(board, items, known, { order, more }),
    };
  });

  async function columnOf(item: ado.RawWorkItem, team: string): Promise<string | null> {
    const { levels } = await setup(team);
    for (const level of levels) {
      const place = placeOf(item, await layout(`${team}/${level.id}`));
      if (place) return placeName(place);
    }
    return null;
  }

  async function linked(ids: number[], known: Types): Promise<TicketRef[]> {
    return (await ado.items(ids, REF_FIELDS)).map((item) => ticketRef(item, known));
  }

  async function linkedPrs(item: ado.RawWorkItem): Promise<TicketPr[]> {
    const own = await projectId();
    const links = (item.relations ?? []).flatMap((r) => {
      const [, owner, id] = PR_LINK.exec(r.url) ?? [];
      return owner && id ? [{ owner, id }] : [];
    });
    const found = await mapLimited(links.slice(-LINKED_PRS), CONCURRENCY, ({ owner, id }) =>
      ado.linkedPr(owner, id).then(
        (pr): TicketPr => {
          const ours = owner.toLowerCase() === own.toLowerCase();
          const link = prAddress(pr.repository.name, pr.pullRequestId, ours ? undefined : owner);
          return {
            id: pr.pullRequestId,
            title: pr.title,
            status: pr.status,
            isDraft: pr.isDraft,
            url: ours ? null : link,
            link,
          };
        },
        (e) => {
          if (ado.isRefused(e)) return null;
          throw e;
        },
      ),
    );
    return found.filter((pr) => pr !== null).sort((a, b) => b.id - a.id);
  }

  return {
    teams,
    async board(wantedTeam?: string, wantedLevel?: string, wantedSprint?: string): Promise<Board> {
      const all = await teams();
      const team = all.find((t) => t.id === wantedTeam) ?? all[0];
      if (!team) throw new AdoError('There is no board to show', 404);
      const [{ levels, usual }, listed] = await Promise.all([setup(team.id), sprintsOf(team.id)]);
      const level = levels.find((l) => l.name === wantedLevel) ?? usual;
      if (!level)
        return { team: team.id, level: '', levels: [], sprints: [], lanes: [], canMove: false, columns: [] };
      const sprint = listed.find((s) => (wantedSprint === 'current' ? s.when : s.id) === wantedSprint);
      return {
        ...(await cards(`${team.id}/${level.id}/${sprint?.path ?? ''}`)),
        sprints: listed.map(({ id, name, when }) => ({ id, name, when })),
      };
    },
    async move(id: number, to: TicketMove): Promise<MovedTicket> {
      const team = (await teams()).find((t) => t.id === to.team);
      const { levels = [], order = null } = team ? await setup(team.id) : {};
      const level = levels.find((l) => l.name === to.level);
      if (!team || !level) throw new AdoError('There is no such board', 404);
      const key = `${team.id}/${level.id}`;
      const [raw, board] = await Promise.all([layout(key), cards(`${key}/`)]);
      const column = raw.columns.find((c) => c.id === to.column);
      const lane = lanesOf(raw).find((l) => l.id === to.lane);
      if (!column || !lane || (to.done && !column.isSplit))
        throw new AdoError('The board has no such place', 400);
      if (!board.canMove) throw new AdoError('You cannot move tickets on this board', 403);
      if (!board.columns.some((c) => c.groups.some((g) => g.cards.some((card) => card.id === id))))
        throw new AdoError('This ticket is not on the board', 404);
      const read = async (...fields: string[]) => {
        const [item] = await ado.items([id], fields);
        if (!item) throw new AdoError('This ticket no longer exists', 404);
        return item;
      };
      const changed = () => new AdoError('This ticket was changed meanwhile, so it was not moved', 409);
      try {
        const item = await read(...boardFields(raw, order));
        if (item.rev !== to.rev) throw changed();
        const type = field(item, 'System.WorkItemType');
        if (!column.stateMappings[type])
          throw new AdoError(`${type} tickets do not go in ${column.name}`, 400);
        const beside = order ? neighbours(board, id, to) : null;
        const rank = beside && rankBetween(beside);
        const changes = changesFor(item, raw, { column, lane, done: to.done });
        if (order && typeof rank === 'number') changes.push({ field: order, value: rank });
        let { rev } = item;
        if (changes.length > 0) {
          try {
            ({ rev } = await ado.changeItem(id, rev, changes));
          } catch (e) {
            const now = await read('System.Id').catch(() => item);
            throw now.rev === item.rev ? e : changed();
          }
        }
        if (!beside || rank !== 'unranked') return { rev, unordered: null };
        const parent = (await read('System.Parent')).fields['System.Parent'];
        const unordered = await ado
          .reorder(team.id, {
            ids: [id],
            parentId: typeof parent === 'number' ? parent : 0,
            previousId: beside.above?.id ?? 0,
            nextId: beside.below?.id ?? 0,
          })
          .then(
            () => null,
            (e: Error) => e.message,
          );
        return { rev: (await read('System.Id')).rev, unordered };
      } finally {
        cards.forget();
      }
    },
    async ticket(id: number, team?: string): Promise<Ticket> {
      const [item, known, all] = await Promise.all([ado.item(id), types(), teams().catch(() => [])]);
      const viewed = all.find((t) => t.id === team) ?? all[0];
      const related = (rel: string) =>
        (item.relations ?? [])
          .filter((r) => r.rel === rel)
          .map((r) => Number(r.url.split('/').at(-1)))
          .filter(Number.isInteger);
      const [parentId] = related('System.LinkTypes.Hierarchy-Reverse');
      const childIds = related('System.LinkTypes.Hierarchy-Forward');
      const owner = field(item, 'System.TeamProject');
      const [column, refs, prs, rawComments] = await Promise.all([
        viewed ? columnOf(item, viewed.id).catch(() => null) : null,
        linked([...(parentId ? [parentId] : []), ...childIds], known),
        linkedPrs(item),
        ado.comments(id, owner),
      ]);
      const comments = rawComments.map((c) => ({
        id: c.id,
        author: person(c.createdBy),
        content: c.format?.toLowerCase() === 'markdown' ? (c.text ?? '') : htmlToMarkdown(c.text ?? ''),
        createdAt: c.createdDate,
      }));
      const texts = TEXTS.flatMap(([name, key]) => {
        const written = field(item, key);
        const markdown = item.multilineFieldsFormat?.[key]?.toLowerCase() === 'markdown';
        const content = markdown ? written.trim() : htmlToMarkdown(written);
        return content ? [{ name, content }] : [];
      });
      const holder = assignee(item);
      return {
        ...ticketRef(item, known),
        column: column ?? (field(item, 'System.BoardColumn') || null),
        assignee: holder,
        texts,
        comments,
        parent: refs.find((r) => r.id === parentId) ?? null,
        children: refs.filter((r) => r.id !== parentId),
        prs,
        mentions: await resolveMentions(
          [...texts, ...comments].map((t) => t.content),
          [...comments.map((c) => c.author), ...(holder ? [holder] : [])],
        ),
        url: `${config.adoBase}/${encodeURIComponent(owner)}/_workitems/edit/${id}`,
      };
    },
    forget() {
      for (const held of [teams, types, setup, layout, sprints, cards]) held.forget();
      mayChange = null;
    },
  };
}
