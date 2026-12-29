import { useEffect } from 'react';
import { copyText } from './plain';
import { toast } from './ui/Toast';

export const copyLink = (url: string) =>
  copyText(url).then(
    () => toast.success('Copied'),
    (e) => toast.error((e as Error).message),
  );

/** Other alphabets have no C, so there the key in its place counts. */
const isC = ({ key, code }: KeyboardEvent) =>
  key.toLowerCase() === 'c' || (code === 'KeyC' && /^\P{ASCII}$/u.test(key));

export function useCopyLinkKey(url: string | undefined) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || !isC(e)) return;
      e.preventDefault();
      if (url && !e.repeat) copyLink(url);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [url]);
}
