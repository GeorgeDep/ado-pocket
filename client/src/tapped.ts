import { set, update } from 'idb-keyval';

type Tapped = { path: string; at: number };

const KEY = 'tapped';
const FRESH_MS = 60_000;

export const keepTapped = (path: string) => set(KEY, { path, at: Date.now() } satisfies Tapped);

export async function takeTapped(): Promise<string | null> {
  let kept: Tapped | undefined;
  await update<Tapped | undefined>(KEY, (tapped) => {
    kept = tapped;
    return undefined;
  });
  return kept && Date.now() - kept.at < FRESH_MS ? kept.path : null;
}
