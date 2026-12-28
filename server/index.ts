import { join } from 'node:path';
import { openAccess } from './front/access';
import { setupCode } from './front/auth';
import { givenSpace } from './front/given';
import { openFront } from './front/open';
import { settings } from './settings';

const given = givenSpace(process.env);
const access = openAccess(settings.dataDir);
if (access.credentials().length === 0) setupCode(access);
export const front = openFront({
  ...{ access, dir: settings.dataDir, given },
  ...{ distDir: join(import.meta.dir, '../dist'), signIn: 'passkey', managedBy: 'everyone' },
});
front.spaces.start();

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: settings.port,
  idleTimeout: 120,
  maxRequestBodySize: 30 * 1024 * 1024,
  fetch: (request) => front.app.fetch(request, { origin: settings.origin }),
});
console.log(`listening on ${server.url}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    server.stop(true);
    await front.stop();
    access.close();
    process.exit(0);
  });
}
