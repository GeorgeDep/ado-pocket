import type { Events } from './events';

const IDLE_MS = 60_000;
const WATCHED_MS = 20_000;
const HEARD_WITHIN_MS = 30_000;

export function startPolling(jobs: Record<string, () => Promise<void>>, events: Events) {
  let timer: Timer | null = null;
  let stopped = false;
  const round = async () => {
    if (stopped) return;
    await Promise.all(
      Object.entries(jobs).map(([name, job]) =>
        job().catch((e: Error) => console.error(`${name} refresh failed:`, e.message)),
      ),
    );
    if (!stopped) timer = setTimeout(round, events.watched() ? WATCHED_MS : IDLE_MS);
  };
  // The Mac app misses an alert sent before it listens, and each is sent once.
  Promise.race([events.heard, Bun.sleep(HEARD_WITHIN_MS)]).then(round);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
