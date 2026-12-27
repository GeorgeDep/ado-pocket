import { ChevronDownIcon, GearIcon, ProjectIcon } from '@primer/octicons-react';
import { memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { matches } from '../../../shared/search';
import type { Board, BoardColumn, Card, Person } from '../../../shared/types';
import { useBoard, useTeams } from '../api';
import { refreshLists, Search } from '../ListFrame';
import { setPrefs, usePrefs } from '../prefs';
import { paths } from '../router';
import { Avatar, Bones, Failure, Segmented } from '../ui/bits';
import { usePhone } from '../ui/hooks';
import { Link } from '../ui/Link';
import { Menu, type MenuItem } from '../ui/Menu';
import { PullRefresh } from '../ui/PullRefresh';
import { TypeIcon } from './bits';
import { KeepPlace } from './KeepPlace';

const PLACE = 'board-column';
const STILL_MS = 120;

const cardsOf = (column: BoardColumn) => column.groups.flatMap((g) => g.cards);

function useChosenBoard(enabled: boolean) {
  const { boardTeam, boardLevel } = usePrefs();
  const teams = useTeams().data ?? [];
  const query = useBoard(boardTeam, boardLevel, enabled && teams.length > 0);
  const team = teams.find((t) => t.id === (query.data?.team ?? boardTeam)) ?? teams[0];
  return { teams, team, query };
}

export function BoardMenu({ className }: { className: string }) {
  const phone = usePhone();
  const { teams, team, query } = useChosenBoard(true);
  const levels = query.data?.levels ?? [];
  const level = query.data?.level;
  const label = levels.length > 1 ? `${team?.name} · ${level}` : (team?.name ?? 'Board');
  if (teams.length < 2 && levels.length < 2) {
    return (
      <span className={className}>
        <ProjectIcon />
        <span className="ellipsis">{label}</span>
      </span>
    );
  }
  const items: MenuItem[] = [
    ...(teams.length > 1
      ? teams.map((t) => ({
          label: t.name,
          checked: t.id === team?.id,
          onSelect: () => setPrefs({ boardTeam: t.id }),
        }))
      : []),
    ...(teams.length > 1 && levels.length > 1 ? (['divider'] as const) : []),
    ...(levels.length > 1
      ? levels.map((l) => ({
          label: l,
          checked: l === level,
          onSelect: () => setPrefs({ boardLevel: l }),
        }))
      : []),
  ];
  return (
    <Menu title="Choose a board" items={items} className={className}>
      <ProjectIcon />
      <span className="ellipsis">{label}</span>
      <ChevronDownIcon size={phone ? 16 : 12} />
    </Menu>
  );
}

type Props = {
  me: Person;
  hidden: boolean;
  selected: number | null;
  tabs?: ReactNode;
  onSettings: () => void;
};

export function BoardPane({ me, hidden, selected, tabs, onSettings }: Props) {
  const phone = usePhone();
  const { boardMine } = usePrefs();
  const { query } = useChosenBoard(!hidden);
  const [text, setText] = useState('');
  const board = query.data;
  const filter = `${boardMine} ${text.trim()}`;
  const columns = useMemo(
    () =>
      (board?.columns ?? []).map((column) => ({
        ...column,
        groups: column.groups
          .map((g) => ({
            ...g,
            cards: g.cards.filter(
              (c) =>
                (!boardMine || c.assignee?.id === me.id) &&
                matches(text.trim(), `#${c.id}`, c.title, c.type.name, c.assignee?.name),
            ),
          }))
          .filter((g) => g.cards.length > 0),
        more: column.more && !boardMine && !text.trim(),
      })),
    [board, boardMine, text, me.id],
  );
  const tools = (
    <>
      <Search name="Board" text={text} onText={setText} />
      <Segmented
        label="Tickets"
        value={boardMine ? 'mine' : 'all'}
        options={[
          { value: 'all', label: 'All' },
          { value: 'mine', label: 'Mine' },
        ]}
        onChange={(v) => setPrefs({ boardMine: v === 'mine' })}
      />
    </>
  );
  return (
    <section className="pane board" aria-label="Board" hidden={hidden}>
      {phone ? (
        <>
          <header className="nav-bar">
            <BoardMenu className="nav-title" />
            <button type="button" className="icon-button" aria-label="Settings" onClick={onSettings}>
              <GearIcon size={20} />
            </button>
          </header>
          <div className="nav-tabs board-tools">{tools}</div>
        </>
      ) : (
        <div className="board-head">
          {tabs}
          <div className="board-tools">{tools}</div>
        </div>
      )}
      {query.isError && !board && <Failure error={query.error} onRetry={query.refetch} />}
      {!board && !query.isError && <Bones rows={12} />}
      {board && (
        <Columns
          key={`${board.team}/${board.level}`}
          board={board}
          columns={columns}
          filter={filter}
          filtered={boardMine || text.trim() !== ''}
          selected={selected}
        />
      )}
    </section>
  );
}

const countOf = (column: BoardColumn) => `${cardsOf(column).length}${column.more ? '+' : ''}`;

type ColumnsProps = {
  board: Board;
  columns: BoardColumn[];
  filter: string;
  filtered: boolean;
  selected: number | null;
};

function Columns({ board, columns, filter, filtered, selected }: ColumnsProps) {
  const phone = usePhone();
  const track = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const heading = useRef(false);
  const still = useRef(0);
  const [at, setAt] = useState(() => {
    const known = columns.findIndex((c) => c.id === sessionStorage.getItem(PLACE));
    return Math.max(0, known);
  });

  const place = useRef(at);
  place.current = at;

  const columnAt = (i: number) => track.current?.children[i] as HTMLElement | undefined;
  const go = (i: number, behavior: ScrollBehavior) => {
    const el = track.current;
    const column = columnAt(i);
    if (!el || !column) return;
    heading.current = behavior === 'smooth';
    settle();
    el.scrollTo({ left: column.offsetLeft - (el.clientWidth - column.offsetWidth) / 2, behavior });
    setAt(i);
  };
  const settle = () => {
    window.clearTimeout(still.current);
    still.current = window.setTimeout(() => {
      heading.current = false;
      follow();
    }, STILL_MS);
  };
  const follow = () => {
    const el = track.current;
    if (!phone || !el || el.clientWidth === 0 || heading.current) return;
    const middle = el.scrollLeft + el.clientWidth / 2;
    const gaps = [...el.children].map((c) => {
      const { offsetLeft, offsetWidth } = c as HTMLElement;
      return Math.abs(offsetLeft + offsetWidth / 2 - middle);
    });
    setAt(gaps.indexOf(Math.min(...gaps)));
  };

  useLayoutEffect(() => {
    const el = track.current;
    if (!phone || !el) return;
    let width = 0;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width || el.clientWidth === 0) return;
      width = el.clientWidth;
      go(place.current, 'instant');
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      window.clearTimeout(still.current);
    };
  }, [phone]);

  const id = columns[at]?.id;
  useEffect(() => {
    if (id && phone) sessionStorage.setItem(PLACE, id);
    const strip = names.current;
    const name = strip?.children[at] as HTMLElement | undefined;
    if (!strip || !name) return;
    strip.scrollTo({
      left: name.offsetLeft - (strip.clientWidth - name.offsetWidth) / 2,
      behavior: 'smooth',
    });
  }, [id, at, phone]);

  // Follows the filter alone: a refresh must never move someone to another column
  useEffect(() => {
    if (!filtered || !phone || !columns[at] || cardsOf(columns[at]).length > 0) return;
    const found = columns.findIndex((c) => cardsOf(c).length > 0);
    if (found >= 0) go(found, 'instant');
  }, [filter]);

  useEffect(() => {
    if (phone || selected === null) return;
    track.current
      ?.querySelector(`[data-ticket="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);

  if (columns.length === 0) return <p className="empty">This team has no board</p>;
  return (
    <>
      {phone && (
        <div className="board-names" role="tablist" aria-label="Columns" ref={names}>
          {columns.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={i === at}
              onClick={() => go(i, 'smooth')}
            >
              {c.name}
              <span className="count">{countOf(c)}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className="board-columns"
        ref={track}
        onScroll={() => {
          settle();
          follow();
        }}
      >
        {columns.map((column, i) => (
          <section key={column.id} className="board-column" aria-label={column.name}>
            {!phone && (
              <h2>
                <span className="ellipsis" title={column.name}>
                  {column.name}
                </span>
                <span className="count">{countOf(column)}</span>
              </h2>
            )}
            <PullRefresh onRefresh={refreshLists}>
              <ColumnCards
                key={board.team}
                column={column}
                filter={filter}
                selected={selected}
                empty={phone && i === at ? (filtered ? 'No tickets match' : 'No tickets') : null}
              />
            </PullRefresh>
          </section>
        ))}
      </div>
    </>
  );
}

type CardsProps = { column: BoardColumn; filter: string; selected: number | null; empty: string | null };

const ColumnCards = memo(function ColumnCards({ column, filter, selected, empty }: CardsProps) {
  return (
    <KeepPlace filter={filter} className="board-cards">
      {column.groups.length === 0 && empty && <p className="empty">{empty}</p>}
      {column.groups.map((group) => (
        <section key={group.name}>
          {group.name && <h3>{group.name}</h3>}
          <ul>
            {group.cards.map((card) => (
              <CardRow key={card.id} card={card} selected={card.id === selected} />
            ))}
          </ul>
        </section>
      ))}
    </KeepPlace>
  );
});

function CardRow({ card, selected }: { card: Card; selected: boolean }) {
  return (
    <li data-ticket={card.id}>
      <Link to={paths.item(card.id)} className="card" aria-current={selected || undefined}>
        <span className="card-head">
          <TypeIcon type={card.type} />
          <span>{card.id}</span>
          {card.assignee && (
            <span className="card-who">
              <span className="ellipsis">{card.assignee.name}</span>
              <Avatar person={card.assignee} />
            </span>
          )}
        </span>
        <span className="card-title">{card.title}</span>
      </Link>
    </li>
  );
}
