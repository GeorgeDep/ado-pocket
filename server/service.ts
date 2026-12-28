import { onAzureState } from './ado/client';
import type { Alert } from './alerts';
import { createApp } from './app';
import { config } from './config';
import { createEvents } from './events';
import { stopGit } from './git';
import type { Said } from './line';
import { createRuns } from './pipelines/service';
import { startPolling } from './polling';
import { createPrSearch } from './pr-search';
import { openStore } from './store';
import { createTotals } from './totals';
import { createWatcher } from './watcher';

export function startService(say: (said: Said) => void) {
  const store = openStore(config.dataDir);
  const events = createEvents();
  let waiting = -1;
  const count = () => {
    const now = store.needingMe();
    if (now !== waiting) say({ type: 'waiting', count: now });
    waiting = now;
  };
  const notify = async (alerts: Alert[]) => {
    count();
    say({ type: 'alerts', alerts });
  };
  const totals = createTotals();
  const search = createPrSearch(store);
  const watcher = createWatcher({ store, notify, events, totals, search });
  const runs = createRuns(store, notify, events);
  const app = createApp({ store, events, watcher, runs, totals, search });

  count();
  events.subscribe((event) => {
    count();
    say({ type: 'event', event });
  });
  onAzureState((state) => say({ type: 'azure', state }));
  const stopPolling = config.watch
    ? startPolling(
        {
          'pull requests': watcher.refresh,
          pipelines: runs.refresh,
          search: async () => void search.refresh(),
        },
        events,
      )
    : () => {};

  let running = true;
  return {
    app,
    events,
    async stop() {
      if (!running) return;
      running = false;
      stopPolling();
      search.stop();
      await stopGit();
      store.close();
    },
  };
}
