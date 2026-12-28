import { timingSafeEqual } from 'node:crypto';
import { stopAzureCli } from './azure-cli';
import { lines, type Opening, type Said, SPACE_KEY, type Told } from './line';

const say = (said: Said) => process.stdout.write(`${JSON.stringify(said)}\n`);

// One project in a process of its own: it is given its settings on its input and ends when that closes.
const input = lines<Opening | Told>(Bun.stdin.stream());
const { key, env } = (await input.next()).value as Opening;
Object.assign(process.env, env);

const { startService } = await import('./service');
const service = startService(say);

const wanted = Buffer.from(key);
const fromTheFront = (request: Request) => {
  const given = Buffer.from(request.headers.get(SPACE_KEY) ?? '');
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  idleTimeout: 0,
  maxRequestBodySize: 30 * 1024 * 1024,
  fetch: (request) =>
    fromTheFront(request) ? service.app.fetch(request) : new Response('Not found', { status: 404 }),
});

let ending: Promise<void> | null = null;
const end = () => {
  ending ??= (async () => {
    server.stop(true);
    await Promise.all([service.stop(), stopAzureCli()]);
    process.exit(0);
  })();
  return ending;
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, end);

say({ type: 'ready', port: server.port as number });
for await (const told of input) if ('type' in told) service.events.attend(told.watching);
await end();
