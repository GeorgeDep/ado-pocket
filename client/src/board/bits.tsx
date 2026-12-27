import {
  AlertIcon,
  BeakerIcon,
  BookIcon,
  BugIcon,
  CommentIcon,
  FlameIcon,
  GearIcon,
  type Icon,
  IssueOpenedIcon,
  MilestoneIcon,
  StarIcon,
  TasklistIcon,
  TrophyIcon,
} from '@primer/octicons-react';
import type { CSSProperties, ReactNode } from 'react';
import type { TicketIcon, TicketRef, TicketType } from '../../../shared/types';
import { useSession, useTeams } from '../api';
import { paths } from '../router';
import { Link } from '../ui/Link';

const icons: Record<TicketIcon, Icon> = {
  book: BookIcon,
  bug: BugIcon,
  milestone: MilestoneIcon,
  trophy: TrophyIcon,
  task: TasklistIcon,
  flask: BeakerIcon,
  comment: CommentIcon,
  flame: FlameIcon,
  alert: AlertIcon,
  star: StarIcon,
  gear: GearIcon,
  ticket: IssueOpenedIcon,
};

export const colored = (color: string) => ({ '--color': color }) as CSSProperties;

export function TypeIcon({ type, size = 16 }: { type: TicketType; size?: number }) {
  const Shape = icons[type.icon];
  return (
    <span className="ticket-type" style={colored(type.color)} title={type.name}>
      <Shape size={size} aria-label={type.name} />
    </span>
  );
}

export function TicketState({ state }: { state: TicketRef['state'] }) {
  return (
    <span className="ticket-state">
      <i style={colored(state.color)} />
      {state.name}
    </span>
  );
}

const EDIT = /^\/(?:[^/]+\/)?_workitems\/edit\/(\d+)\/?$/i;

type LinkProps = { href: string; className?: string; children: ReactNode };

export function TicketLink({ href, className, children }: LinkProps) {
  const adoUrl = useSession().data?.adoUrl;
  const hasBoard = Boolean(useTeams().data?.length);
  const id = hasBoard && adoUrl && href.startsWith(adoUrl) ? EDIT.exec(href.slice(adoUrl.length))?.[1] : null;
  if (id) {
    return (
      <Link to={paths.item(Number(id))} over className={className}>
        {children}
      </Link>
    );
  }
  return (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
