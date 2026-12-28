import { join } from 'node:path';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import type { Entrance, NewSpace, ServerEvent, Session, Space, SpaceState } from '../../shared/types';
import { SignInNeeded } from '../azure-cli';
import { serveWebApp } from '../web-app';
import type { Access } from './access';
import { createAuth, type Env, sameOriginOnly } from './auth';
import type { EventFeed } from './feed';
import { AccountError, organizationName } from './organizations';
import type { createPush } from './push';
import type { Spaces } from './spaces';

export type FrontOptions = {
  distDir: string;
  signIn: Entrance['signIn'];
  /** Who may add, rename and remove spaces: every signed-in device, or only the app this server is part of. */
  managedBy: 'everyone' | 'app';
  /** Kept apart from the one of another server on the same host, because cookies do not tell ports apart. */
  cookie?: string;
};
type Deps = FrontOptions & {
  access: Access;
  push: ReturnType<typeof createPush>;
  spaces: Spaces;
  feed: EventFeed;
};

const CSP = [
  "default-src 'self'",
  "img-src 'self' https: data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const CHALLENGE = /^[\w-]{43}$/;
const JOIN_CODE = /^[\w-]{43}$/;
const TENANT = /^[0-9a-f-]{36}$/i;
const LONGEST_TOKEN = 1000;
const STATE_WITHIN_MS = 10_000;

const bad = (message: string) => new HTTPException(400, { message });
/** The same request for the space in the address, and for the first one as before there were several. */
const either = (path: string) => [`/api/s/:space${path}`, `/api${path}`];

export function createFront(deps: Deps) {
  const { access, push, spaces, feed, distDir, signIn, managedBy, cookie } = deps;
  const { accounts } = spaces;
  const auth = createAuth(access, cookie);
  const app = new Hono<Env>();

  const spaceOf = (c: Context<Env>): Space => {
    const id = c.req.param('space');
    const space = id === undefined ? spaces.home() : spaces.find(id);
    if (!space) throw new HTTPException(404, { message: 'That space is no longer here' });
    return space;
  };
  const manages = (c: Context<Env>) => managedBy === 'everyone' || c.env.local === true;

  app.use(async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', CSP);
  });
  app.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    if (e instanceof SignInNeeded) return c.json({ error: e.message }, 409);
    if (e instanceof AccountError) return c.json({ error: e.message }, e.status);
    console.error(e);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });

  app.use('/api/*', sameOriginOnly);

  app.get('/api/entrance', (c) => {
    const signedIn = auth.signedIn(c);
    const entrance: Entrance = {
      signedIn,
      signIn,
      needsSetup: signIn === 'passkey' && auth.needsSetup(),
      pushKey: push.publicKey,
      manages: signedIn && manages(c),
      spaces: signedIn ? spaces.list() : [],
      accounts: signedIn ? spaces.people() : [],
    };
    return c.json(entrance);
  });
  app.on('GET', either('/session'), async (c) => {
    const signedIn = auth.signedIn(c);
    const space = signedIn ? (c.req.param('space') ? spaceOf(c) : spaces.home()) : null;
    const asked = space
      ? await Promise.race([
          spaces.fetch(space.id, new Request(c.req.url), '/api/state').then(
            async (res) => (res.ok ? ((await res.json()) as SpaceState) : null),
            () => null,
          ),
          Bun.sleep(STATE_WITHIN_MS),
        ])
      : null;
    const now = space ? spaces.find(space.id) : null;
    const session: Session = {
      signedIn,
      signIn,
      needsSetup: signIn === 'passkey' && auth.needsSetup(),
      me: asked?.me ?? null,
      azure: now?.azure ?? 'ok',
      adoUrl: now?.adoUrl ?? '',
      projectUrl: now?.projectUrl ?? '',
      pushKey: push.publicKey,
    };
    return c.json(session);
  });
  app.post('/api/passkey/register-options', async (c) => {
    const { code } = await c.req.json<{ code?: string }>();
    if (!auth.mayRegister(c, code)) return c.json({ error: 'That setup link is no longer valid' }, 403);
    return c.json(await auth.registrationOptions(c));
  });
  app.post('/api/passkey/register', async (c) => {
    const { code, response } = await c.req.json<{ code?: string; response: RegistrationResponseJSON }>();
    if (!auth.mayRegister(c, code)) return c.json({ error: 'That setup link is no longer valid' }, 403);
    if (!(await auth.register(c, response))) return c.json({ error: 'The passkey was not accepted' }, 400);
    return c.json({ ok: true });
  });
  app.post('/api/passkey/sign-in-options', async (c) => c.json(await auth.signInOptions(c)));
  app.post('/api/passkey/sign-in', async (c) => {
    const ok = await auth.signIn(c, await c.req.json()).catch(() => false);
    return ok ? c.json({ ok }) : c.json({ error: 'The passkey was not accepted' }, 401);
  });
  app.post('/api/join', async (c) => {
    const { code } = await c.req.json<{ code?: string }>();
    const next = signIn === 'code' && code ? auth.join(c, code) : null;
    return next ? c.json({ next }) : c.json({ error: 'That code is wrong or has expired' }, 403);
  });
  app.post('/api/connect/token', async (c) => {
    const { code, verifier } = await c.req.json<{ code?: string; verifier?: string }>();
    const token = code && verifier ? auth.redeemConnect(code, verifier) : null;
    return token ? c.json({ token }) : c.json({ error: 'Sign in again to connect this app' }, 403);
  });

  app.use('/api/*', auth.requireSession);

  app.post('/api/connect', async (c) => {
    const { challenge } = await c.req.json<{ challenge?: string }>();
    if (!challenge || !CHALLENGE.test(challenge)) throw bad('Open this page from the app');
    return c.json({ code: auth.connect(challenge) });
  });
  app.post('/api/sign-out', (c) => {
    auth.signOut(c);
    return c.json({ ok: true });
  });

  app.on('POST', either('/azure/sign-in'), async (c) => {
    const space = spaceOf(c);
    const tenant = spaces.tenantOf(space.id);
    return c.json(await accounts.signIn({ account: space.account, tenant, here: c.env.local === true }));
  });
  app.on('GET', either('/azure/sign-in/:id'), async (c) =>
    c.json(await accounts.answer(c.req.param('id') ?? '')),
  );
  app.on('DELETE', either('/azure/sign-in/:id'), (c) => {
    accounts.giveUp(c.req.param('id') ?? '');
    return c.json({ ok: true });
  });
  app.on('GET', either('/events'), (c) => {
    const space = spaceOf(c);
    const named = c.req.param('space') !== undefined;
    return streamSSE(c, async (stream) => {
      const queue: ServerEvent[] = [];
      let wake = () => {};
      const push = (e: ServerEvent) => {
        queue.push(e);
        wake();
      };
      const unlisten = spaces.listen(space.id, c.req.query('idle') === undefined);
      const unsubscribe = feed.subscribe((from, event) => {
        if (from === space.id || (named && (from === null || event.type === 'alert'))) push(event);
      });
      const leave = () => {
        unsubscribe();
        unlisten();
        wake();
      };
      stream.onAbort(leave);
      await stream.writeSSE({ event: 'ping', data: '' });
      while (!stream.aborted) {
        const next = queue.shift();
        if (next) {
          await stream.writeSSE({ data: JSON.stringify(next) });
          continue;
        }
        const timedOut = await Promise.race([
          new Promise<false>((resolve) => {
            wake = () => resolve(false);
          }),
          Bun.sleep(25_000).then(() => true),
        ]);
        if (timedOut) await stream.writeSSE({ event: 'ping', data: '' });
      }
    });
  });

  app.put('/api/push', async (c) => {
    const { endpoint, keys } = await c.req.json<{
      endpoint: string;
      keys: { p256dh: string; auth: string };
    }>();
    const sessionHash = auth.sessionHash(c);
    if (!sessionHash || !endpoint?.startsWith('https://')) throw bad('That is not a push subscription');
    const target = { endpoint, ...keys, sessionHash };
    const known = access.pushTargets().some((t) => t.endpoint === endpoint);
    access.savePushTarget(target);
    if (!known) await push.confirm(target);
    return c.json({ ok: true });
  });
  app.get('/api/alerts', (c) => c.json(push.sentWithin(Number(c.req.query('within')))));
  app.delete('/api/push', async (c) => {
    const { endpoint } = await c.req.json<{ endpoint: string }>();
    access.removePushTarget(endpoint);
    return c.json({ ok: true });
  });

  const managing = new Hono<Env>();
  for (const path of ['/spaces/*', '/accounts/*'])
    managing.use(path, async (c, next) => {
      if (!manages(c)) return c.json({ error: 'Do this in the app on your Mac' }, 403);
      await next();
    });
  const accessToken = (text: unknown): string => {
    const token = typeof text === 'string' ? text.trim() : '';
    if (!token || token.length > LONGEST_TOKEN || /\s/.test(token)) throw bad('Enter an access token');
    return token;
  };
  managing.post('/spaces', async (c) => {
    const { account, organization, project } = await c.req.json<Partial<NewSpace>>();
    if (!account || !organization || !project) throw bad('Choose a project');
    return c.json(await spaces.add({ account, organization, project }));
  });
  managing.patch('/spaces/:id', async (c) => {
    const { name } = await c.req.json<{ name?: string }>();
    return c.json(spaces.rename(c.req.param('id'), String(name ?? '')));
  });
  managing.delete('/spaces/:id', async (c) => {
    await spaces.remove(c.req.param('id'));
    return c.json({ ok: true });
  });
  managing.post('/accounts/token', async (c) => {
    const { organization, token } = await c.req.json<{ organization?: string; token?: string }>();
    const name = organizationName(organization ?? '');
    if (!name) throw bad('That is not the name of an organization');
    return c.json({ account: await accounts.addToken(name, accessToken(token)) });
  });
  managing.put('/accounts/:id/token', async (c) => {
    const { token } = await c.req.json<{ token?: string }>();
    await accounts.renewToken(c.req.param('id'), accessToken(token));
    return c.json({ ok: true });
  });
  managing.post('/accounts/sign-in', async (c) => {
    const { account, tenant } = await c.req.json<{ account?: string; tenant?: string }>();
    if (tenant && !TENANT.test(tenant)) throw bad('That is not a directory');
    const here = c.env.local === true;
    return c.json(await accounts.signIn({ account: account ?? null, tenant: tenant ?? null, here }));
  });
  managing.get('/accounts/sign-in/:id', async (c) => c.json(await accounts.answer(c.req.param('id'))));
  managing.delete('/accounts/sign-in/:id', (c) => {
    accounts.giveUp(c.req.param('id'));
    return c.json({ ok: true });
  });
  managing.get('/accounts/:id/organizations', async (c) => {
    const typed = c.req.query('named');
    const named = typed ? organizationName(typed) : null;
    if (typed && !named) throw bad('That is not the name of an organization');
    return c.json(await accounts.organizations(c.req.param('id'), named));
  });
  managing.post('/accounts/:id/sign-out', async (c) => {
    await spaces.signOut(c.req.param('id'));
    return c.json({ ok: true });
  });
  managing.delete('/accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (spaces.list().some((s) => s.account === id))
      throw new HTTPException(409, { message: 'A space still uses that account' });
    await accounts.forget(id);
    return c.json({ ok: true });
  });
  app.route('/api', managing);

  app.all('/api/s/:space/*', (c) => {
    const { pathname, search } = new URL(c.req.url);
    const space = spaceOf(c);
    return spaces.fetch(space.id, c.req.raw, `/api${pathname.slice(`/api/s/${space.id}`.length)}${search}`);
  });
  app.all('/api/*', (c) => {
    const { pathname, search } = new URL(c.req.url);
    return spaces.fetch(spaceOf(c).id, c.req.raw, `${pathname}${search}`);
  });

  // A Home Screen app shares no cookies with the browser it was added from, so its icon carries a code of its own.
  app.get('/manifest.webmanifest', async (c, next) => {
    const code = c.req.query('join');
    if (!code || !JOIN_CODE.test(code)) return next();
    const manifest = await Bun.file(join(distDir, 'manifest.webmanifest')).json();
    return c.json({ ...manifest, start_url: `/?join=${code}` }, 200, {
      'Content-Type': 'application/manifest+json',
      'Cache-Control': 'no-store',
    });
  });
  app.get('/install', async (c, next) => {
    const code = c.req.query('join');
    if (!code || !JOIN_CODE.test(code)) return next();
    const page = await Bun.file(join(distDir, 'index.html')).text();
    return c.html(page.replace('/manifest.webmanifest', `/manifest.webmanifest?join=${code}`), 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('*', (c) => serveWebApp(distDir, new URL(c.req.url).pathname));

  return app;
}
