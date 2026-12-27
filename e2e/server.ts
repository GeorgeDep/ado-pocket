import { ado, origin } from '../test/env';
import { ana } from '../test/fake-ado';
import '../server/index';
import { openAccess } from '../server/access';
import { forgetPermissions } from '../server/ado/permissions';
import { config } from '../server/config';
import { signIn } from '../test/session';

if (config.adoBase !== ado.url || config.adoToken !== 'fake')
  throw new Error('Tests must use the fake server');

const access = openAccess(config.dataDir);
Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.CONTROL_PORT),
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/session') return new Response(signIn(access));
    if (url.pathname === '/setup-link')
      return new Response(`${origin}/setup#${access.get('setupCode') ?? ''}`);
    if (url.pathname === '/deny') {
      ado.state.denied = new Set(url.searchParams.getAll('permission').map(Number));
      forgetPermissions();
    }
    if (url.pathname === '/boards') ado.boards.state.access = url.searchParams.get('access') as 'refused';
    if (url.pathname === '/ticket') {
      const { id, ...ticket } = Object.fromEntries(url.searchParams) as Record<string, string>;
      ado.boards.add({ type: 'Bug', state: 'New', title: '', ...ticket, id: Number(id) });
    }
    if (url.pathname === '/change') {
      const { id, ...fields } = Object.fromEntries(url.searchParams) as Record<string, string>;
      ado.boards.change(Number(id), fields);
    }
    if (url.pathname === '/commit') {
      const { branch = '', path = '' } = Object.fromEntries(url.searchParams);
      ado.commit(branch, [{ path, body: 'More\n' }]);
    }
    if (url.pathname === '/thread')
      return new Response(`${ado.addThread(Number(url.searchParams.get('pr')), ana, 'One more thing').id}`);
    if (url.pathname === '/writes') return Response.json(ado.state.writes);
    if (url.pathname === '/pr') return Response.json(ado.state.prs.get(Number(url.searchParams.get('id'))));
    return new Response('ok');
  },
});
