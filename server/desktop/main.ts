import { timingSafeEqual } from 'node:crypto';
import type { PhoneWay } from '../../shared/types';
import { stopAzureCli } from '../azure-cli';
import { openAccess } from '../front/access';
import { memoryVault } from '../front/book';
import { openFront } from '../front/open';
import type { Former } from '../front/spaces';
import { createDesk } from './desk';
import { createPhone } from './phone';

type Settings = {
  home: string;
  web: string;
  session: string;
  /** The project that the app had open before it had spaces. */
  former: Former | null;
  /** The access tokens in the Keychain, by account. */
  tokens: Record<string, string>;
  phone: PhoneWay | null;
};

async function runEngine() {
  const input = Bun.stdin.stream().pipeThrough(new TextDecoderStream()).getReader();
  let typed = '';
  while (!typed.includes('\n')) {
    const { value, done } = await input.read();
    if (done) process.exit(2);
    typed += value;
  }
  const { home, web, session, former, tokens, phone: way } = JSON.parse(typed) as Settings;

  process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
    .filter(Boolean)
    .join(':');

  const access = openAccess(home);
  const front = openFront({
    ...{ access, dir: home, vault: memoryVault(tokens), distDir: web },
    ...{ signIn: 'code', managedBy: 'app' },
  });
  const { spaces } = front;
  if (former) spaces.takeFormer(former);
  spaces.start();

  const phone = createPhone(access, (request, origin) => front.app.fetch(request, { origin }));
  const desk = createDesk({ access, phone });
  front.feed.subscribe((space) => {
    if (space !== null || spaces.list().length > 0) return;
    access.disconnectAll();
    phone.stop().catch((e: Error) => console.error('phone access did not stop:', e.message));
  });

  const wanted = Buffer.from(`ado_pocket=${session}`);
  const fromTheApp = (request: Request) => {
    const given = Buffer.from(request.headers.get('cookie') ?? '');
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  };

  const server: Bun.Server<undefined> = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    maxRequestBodySize: 30 * 1024 * 1024,
    fetch(request) {
      if (!fromTheApp(request)) return new Response('Not found', { status: 404 });
      const env = { origin: `http://127.0.0.1:${server.port}`, local: true };
      const isDesk = new URL(request.url).pathname.startsWith('/api/desktop/');
      return (isDesk ? desk : front.app).fetch(request, env);
    },
  });

  if (way && spaces.list().length > 0)
    await phone.start(way).catch((e: Error) => console.error('phone access failed:', e.message));
  process.stdout.write(`${JSON.stringify({ port: server.port })}\n`);

  while (!(await input.read()).done);
  await Promise.all([phone.stop(), stopAzureCli()]);
  server.stop(true);
  await front.stop();
  access.close();
  process.exit(0);
}

if (process.argv[2] === 'space') await import('../space');
else await runEngine();
