import type { AnchorHTMLAttributes } from 'react';
import { useSpace } from '../space';

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; over?: boolean };

export function Link({ to, over, children, ...rest }: Props) {
  const { href, navigation } = useSpace();
  return (
    <a
      {...rest}
      href={href(to)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        navigation.navigate(to, { over });
      }}
    >
      {children}
    </a>
  );
}
