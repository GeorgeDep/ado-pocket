import { ChevronLeftIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { SpaceSwitch } from '../SpaceSwitch';
import { useSpace } from '../space';

type Props = { title: ReactNode; detail?: ReactNode; tabs?: ReactNode; children?: ReactNode };

export function NavBar({ title, detail, tabs, children }: Props) {
  const { goUp } = useSpace().navigation;
  return (
    <header className="nav-bar titled">
      <span className="nav-side">
        <button type="button" className="icon-button" aria-label="Back" onClick={() => goUp()}>
          <ChevronLeftIcon size={24} />
        </button>
        <SpaceSwitch place="nav-bar" />
      </span>
      <span className="nav-heading">
        <strong className="ellipsis">{title}</strong>
        {detail && <span className="ellipsis">{detail}</span>}
      </span>
      <span className="nav-side">{children}</span>
      {tabs && <div className="nav-tabs">{tabs}</div>}
    </header>
  );
}
