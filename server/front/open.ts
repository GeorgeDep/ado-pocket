import type { Space } from '../../shared/types';
import type { Alert } from '../alerts';
import type { Access } from './access';
import { createFront, type FrontOptions } from './app';
import { openBook, type Vault } from './book';
import { createFeed } from './feed';
import type { Launch } from './launch';
import { createPush } from './push';
import { createSpaces, type Given, pagesOf } from './spaces';

type Options = FrontOptions & {
  access: Access;
  dir: string;
  given?: Given | null;
  /** Where access tokens are kept, when that is not the database. */
  vault?: Vault;
  start?: Launch;
};

/** What a notification says and opens, told apart from the same item in another space. */
export const addressed = (space: Space, several: boolean, alert: Alert): Alert => ({
  about: space.home ? alert.about : `${space.id}/${alert.about}`,
  title: several ? `${space.label}: ${alert.title}` : alert.title,
  body: alert.body,
  path: `${pagesOf(space)}${alert.path}`,
});

/** The front of the app: who may come in, the spaces behind it, and the notifications of all of them. */
export function openFront({ access, dir, given, vault, start, ...options }: Options) {
  const book = openBook(dir);
  const feed = createFeed();
  const spaces = createSpaces({
    ...{ dir, book, vault: vault ?? book.vault, given, start },
    hears: {
      event: feed.emit,
      alerts(space, alerts) {
        const several = book.spaces().length > 1;
        const sent = alerts.map((alert) => addressed(space, several, alert));
        for (const alert of sent) feed.emit(space.id, { type: 'alert', ...alert });
        push.send(sent).catch((e: Error) => console.error('push failed', e.message));
      },
    },
  });
  const push = createPush(access, spaces.waiting);
  const app = createFront({ access, push, spaces, feed, ...options });
  return {
    app,
    spaces,
    push,
    feed,
    async stop() {
      await spaces.stop();
      book.close();
    },
  };
}
