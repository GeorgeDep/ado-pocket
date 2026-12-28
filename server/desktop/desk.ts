import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { DesktopState, PhoneWay } from '../../shared/types';
import { cliInstalled } from '../azure-cli';
import type { Access } from '../front/access';
import { type Env, sameOriginOnly } from '../front/auth';
import type { createPhone } from './phone';

type Deps = {
  access: Access;
  phone: ReturnType<typeof createPhone>;
};

async function gitInstalled(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  if (Bun.which('git', { PATH: process.env.PATH }) !== '/usr/bin/git') return true;
  return (await Bun.spawn(['xcode-select', '-p'], { stdout: 'ignore', stderr: 'ignore' }).exited) === 0;
}

/** What only the Mac app may ask of its engine. */
export function createDesk({ access, phone }: Deps) {
  const desk = new Hono<Env>().basePath('/api/desktop');
  desk.use(sameOriginOnly);
  desk.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    console.error(e);
    return c.json({ error: e.message }, 502);
  });

  desk.get('/state', async (c) => {
    const cli = cliInstalled();
    const state: DesktopState = { cli, git: await gitInstalled() };
    return c.json(state);
  });
  desk.post('/tools', async (c) => {
    await Bun.spawn(['xcode-select', '--install'], { stdout: 'ignore', stderr: 'ignore' }).exited;
    return c.json({ ok: true });
  });

  desk.get('/phone', async (c) => c.json(await phone.state()));
  desk.put('/phone', async (c) => {
    const { way } = await c.req.json<{ way: PhoneWay | null }>();
    if (way) await phone.start(way);
    else await phone.stop();
    return c.json(await phone.state());
  });
  desk.post('/phone/invitation', (c) => {
    const invitation = phone.invite();
    return invitation ? c.json(invitation) : c.json({ error: 'Turn on phone access first' }, 409);
  });
  desk.delete('/phone/devices/:id', async (c) => {
    access.removeSession(c.req.param('id'));
    return c.json(await phone.state());
  });

  return desk;
}
