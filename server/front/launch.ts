import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { ServerEvent } from '../../shared/types';
import type { Alert } from '../alerts';
import { lines, type Said, SPACE_KEY, type Told } from '../line';

const FIRST_REST_MS = 500;
const LONGEST_REST_MS = 60_000;
const STEADY_MS = 60_000;
const READY_WITHIN_MS = 15_000;
const PASSED_ON = ['accept', 'accept-encoding', 'content-type', 'if-none-match', 'range'];
const KEPT_BACK = ['connection', 'keep-alive', 'set-cookie', 'transfer-encoding'];

/** Settings that belong to one space and must never come from the environment of the front. */
export const OWN_SETTINGS = [
  ...['ADO_ORG_URL', 'ADO_PROJECT', 'ADO_PAT', 'ADO_TOKEN', 'TRIM_NAMES', 'DATA_DIR'],
  ...['AZURE_CONFIG_DIR', 'AZURE_TENANT', 'AZURE_DEVOPS_EXT_PAT', 'PORT', 'ORIGIN'],
];

export type Hears = {
  event(event: ServerEvent): void;
  alerts(alerts: Alert[]): void;
  waiting(count: number): void;
  azure(state: 'ok' | 'expired'): void;
};
export type Launched = {
  /** Answers a request whose address starts at the space's own `/api`. */
  fetch(request: Request, path: string): Promise<Response>;
  attend(watching: boolean): void;
  stop(): Promise<void>;
};
export type Launch = (env: Record<string, string>, hears: Hears) => Launched;

const isCompiled = import.meta.dir.startsWith('/$bunfs');
const command = [process.execPath, ...(isCompiled ? [] : [join(import.meta.dir, '../space.ts')]), 'space'];

const unavailable = () => Response.json({ error: 'This space is starting' }, { status: 503 });

/** Runs a space in a process of its own, and starts it again when it ends by itself. */
export const launch: Launch = (env, hears) => {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !OWN_SETTINGS.includes(k)),
  );
  let ready = Promise.withResolvers<{ port: number; key: string }>();
  let proc: Bun.Subprocess<'pipe', 'pipe', 'inherit'> | null = null;
  let told: Told | null = null;
  let rest = FIRST_REST_MS;
  let again: Timer | null = null;
  let stopped = false;

  const tell = (said: object) => {
    proc?.stdin.write(`${JSON.stringify(said)}\n`);
    proc?.stdin.flush();
  };
  const hear = (said: Said, key: string) => {
    if (said.type === 'ready') ready.resolve({ port: said.port, key });
    else if (said.type === 'event') hears.event(said.event);
    else if (said.type === 'alerts') hears.alerts(said.alerts);
    else if (said.type === 'waiting') hears.waiting(said.count);
    else hears.azure(said.state);
  };
  function start() {
    const key = randomBytes(32).toString('base64url');
    const at = Date.now();
    const mine = Bun.spawn(command, { env: inherited, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
    proc = mine;
    tell({ key, env });
    if (told) tell(told);
    (async () => {
      for await (const said of lines<Said>(mine.stdout)) hear(said, key);
    })().catch((e: Error) => console.error('a space could not be heard:', e.message));
    mine.exited.then((code) => {
      if (stopped) return;
      console.error(`a space ended by itself (${code})`);
      proc = null;
      ready = Promise.withResolvers();
      rest = Date.now() - at > STEADY_MS ? FIRST_REST_MS : Math.min(rest * 2, LONGEST_REST_MS);
      again = setTimeout(start, rest);
    });
  }
  start();

  return {
    async fetch(request, path) {
      const open = await Promise.race([ready.promise, Bun.sleep(READY_WITHIN_MS)]);
      if (!open || stopped) return unavailable();
      const headers = new Headers({ [SPACE_KEY]: open.key });
      for (const name of PASSED_ON) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      try {
        const answer = await fetch(`http://127.0.0.1:${open.port}${path}`, {
          method: request.method,
          headers,
          body: request.body,
          redirect: 'manual',
          signal: request.signal,
          decompress: false,
          timeout: false,
        } as RequestInit);
        const passed = new Headers(answer.headers);
        for (const name of KEPT_BACK) passed.delete(name);
        return new Response(answer.body, { status: answer.status, headers: passed });
      } catch (e) {
        if (request.signal.aborted) return new Response(null, { status: 499 });
        console.error('a space did not answer:', (e as Error).message);
        return unavailable();
      }
    },
    attend(watching) {
      told = { type: 'attend', watching };
      tell(told);
    },
    async stop() {
      stopped = true;
      if (again) clearTimeout(again);
      proc?.stdin.end();
      await proc?.exited;
    },
  };
};
