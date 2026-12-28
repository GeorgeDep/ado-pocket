import { readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Account, NewSpace, ServerEvent, Space } from '../../shared/types';
import type { Alert } from '../alerts';
import { type Accounts, createAccounts } from './accounts';
import type { AccountRow, Book, SpaceRow, Vault } from './book';
import { ID, newId } from './ids';
import { type Launch, type Launched, launch } from './launch';
import { AccountError, organizationName, organizationUrl } from './organizations';

const LONGEST_NAME = 60;
const FIRST_ACCOUNT = 'first';
const NAMELESS = 'Microsoft';

/** The space a server has from its settings. */
export type Given = { env: Record<string, string>; organization: string; url: string; project: string };
/** The project that an earlier version of the Mac app had open. */
export type Former = {
  kind: AccountRow['kind'];
  organization: string;
  tenant: string | null;
  id: string;
  name: string;
};
type Running = { launched: Launched | null; waiting: number; azure: 'ok' | 'expired' };
type Hears = {
  /** `space` is null when the list of spaces itself changed. */
  event(space: string | null, event: ServerEvent): void;
  alerts(space: Space, alerts: Alert[]): void;
};
type Deps = { dir: string; book: Book; vault: Vault; given?: Given | null; start?: Launch; hears: Hears };

export type Spaces = ReturnType<typeof createSpaces>;

export const pagesOf = (space: Pick<Space, 'id' | 'home'>) => (space.home ? '' : `/s/${space.id}`);

const refused = (error: string, status: number) => Response.json({ error }, { status });

export function createSpaces({ dir, book, vault, given = null, start = launch, hears }: Deps) {
  const running = new Map<string, Running>();
  const restarting = new Map<string, Promise<void>>();
  const watchers = new Map<string, number>();
  let stopped = false;
  let listeners = 0;

  const accounts: Accounts = createAccounts({
    ...{ dir, book, vault, fixedToken: given?.env.ADO_PAT ?? null },
    onSignedIn: (account) => restart(account),
  });

  const row = (id: string) => book.spaces().find((s) => s.id === id) ?? null;
  const listed = (s: SpaceRow): Space => {
    const adoUrl = s.fixed && given ? given.url : organizationUrl(s.organization);
    const now = running.get(s.id);
    const signedIn = accounts.find(s.account)?.signedIn === true;
    return {
      ...{
        id: s.id,
        name: s.name,
        label: labelOf(s),
        account: s.account,
        organization: s.organization,
        project: s.project,
      },
      ...{
        projectId: s.projectId,
        adoUrl,
        projectUrl: `${adoUrl}/${encodeURIComponent(s.project)}`,
        home: s.home,
        fixed: s.fixed,
      },
      azure: signedIn && now ? now.azure : 'expired',
      hue: huesOf(book.spaces()).get(s.id) ?? 0,
      waiting: now?.waiting ?? 0,
    };
  };
  function labelOf(space: SpaceRow): string {
    const alike = book.spaces().filter((s) => s.id !== space.id && s.name === space.name);
    if (alike.length === 0) return space.name;
    const parts = [space.name, space.organization];
    const near = alike.filter((s) => s.organization === space.organization);
    if (near.some((s) => s.project !== space.project)) parts.push(space.project);
    if (near.some((s) => s.project === space.project)) parts.push(accounts.find(space.account)?.name ?? '');
    return parts.filter(Boolean).join(' · ');
  }
  const list = () => book.spaces().map(listed);
  const changed = () => hears.event(null, { type: 'spaces' });

  /** All that the process of a space is given, or null while its account is signed out. */
  function environment(space: SpaceRow): Record<string, string> | null {
    const account = accounts.find(space.account);
    if (!account?.signedIn) return null;
    if (space.fixed && given) return { ...given.env, DATA_DIR: join(dir, space.folder) };
    const env = {
      ADO_ORG_URL: organizationUrl(space.organization),
      ADO_PROJECT: space.project,
      DATA_DIR: join(dir, space.folder),
    };
    if (account.kind === 'token') {
      const token = accounts.tokenOf(account);
      return token ? { ...env, ADO_PAT: token } : null;
    }
    const folder = account.folder === null ? process.env.AZURE_CONFIG_DIR : join(dir, account.folder);
    return {
      ...env,
      AZURE_TENANT: space.tenant ?? '',
      ...(folder ? { AZURE_CONFIG_DIR: folder } : {}),
      ...(account.folder === null
        ? {}
        : { AZURE_CORE_LOGIN_EXPERIENCE_V2: 'off', AZURE_CORE_COLLECT_TELEMETRY: 'no' }),
    };
  }

  function open(space: SpaceRow) {
    const now: Running = { launched: null, waiting: 0, azure: 'ok' };
    running.set(space.id, now);
    const env = environment(space);
    if (!env) return;
    const current = () => running.get(space.id) === now;
    now.launched = start(env, {
      event(event) {
        if (current()) hears.event(space.id, event);
      },
      alerts(alerts) {
        const told = current() ? row(space.id) : null;
        if (told) hears.alerts(listed(told), alerts);
      },
      waiting(count) {
        now.waiting = count;
        if (current()) changed();
      },
      azure(state) {
        now.azure = state;
        if (!current()) return;
        hears.event(space.id, { type: 'azure' });
        changed();
      },
    });
    if (listeners > 0) now.launched.attend((watchers.get(space.id) ?? 0) > 0);
  }
  async function close(id: string) {
    const was = running.get(id);
    running.delete(id);
    await was?.launched?.stop();
  }
  async function restartOne(id: string) {
    await close(id);
    const space = row(id);
    if (space && !stopped) open(space);
    hears.event(id, { type: 'azure' });
  }
  async function restart(account: string) {
    const theirs = book.spaces().filter((s) => s.account === account);
    await Promise.all(
      theirs.map(({ id }) => {
        const job = restartOne(id).finally(() => restarting.delete(id));
        restarting.set(id, job);
        return job;
      }),
    );
    changed();
  }

  function keep(space: Omit<SpaceRow, 'home'>) {
    const saved: SpaceRow = {
      ...space,
      home: !book.spaces().some((s) => s.home) && book.spaces().length === 0,
    };
    book.saveSpace(saved);
    return saved;
  }

  function takeGiven({ env, organization, project }: Given) {
    const token = Boolean(env.ADO_PAT);
    const known = book.spaces().find((s) => s.fixed);
    book.saveAccount({
      ...{ id: FIRST_ACCOUNT, kind: token ? 'token' : 'microsoft', folder: null },
      ...{ organization: token ? organization : null, fixed: true, signedIn: true },
      name: token ? organization : (accounts.find(FIRST_ACCOUNT)?.name ?? NAMELESS),
    });
    const tenant = env.AZURE_TENANT || null;
    if (known) {
      const name = known.name === known.project ? project : known.name;
      book.saveSpace({ ...known, name, organization, tenant, project });
    } else {
      keep({
        ...{ id: newId(), account: FIRST_ACCOUNT, name: project, organization, tenant, project },
        ...{ projectId: null, folder: '', fixed: true },
      });
    }
  }

  /** Takes over what an earlier version of the Mac app had open, wherever that version kept it. */
  function takeFormer({ kind, organization, tenant, id, name }: Former) {
    if (book.get<string>('former')) return;
    book.set('former', id);
    book.saveAccount({
      ...{ id: FIRST_ACCOUNT, kind, name: kind === 'token' ? organization : NAMELESS },
      ...{ folder: kind === 'token' ? null : 'azure', organization: kind === 'token' ? organization : null },
      ...{ fixed: false, signedIn: true },
    });
    keep({
      ...{ id: newId(), account: FIRST_ACCOUNT, name, organization, tenant, projectId: id, project: name },
      ...{ folder: join('projects', id), fixed: false },
    });
  }

  function clearUp() {
    const spaces = book.spaces();
    for (const account of spaces.length > 0 ? book.accounts() : [])
      if (!spaces.some((s) => s.account === account.id)) accounts.forget(account.id).catch(() => {});
    const used = new Set([...spaces.map((s) => s.folder), ...book.accounts().map((a) => a.folder)]);
    for (const kind of ['spaces', 'accounts'])
      for (const name of names(join(dir, kind)))
        if (ID.test(name) && !used.has(join(kind, name)))
          rm(join(dir, kind, name), { recursive: true, force: true }).catch(() => {});
  }

  if (given) takeGiven(given);

  return {
    accounts,
    list,
    restart,
    takeFormer,
    find: (id: string) => {
      const space = row(id);
      return space ? listed(space) : null;
    },
    home: () => list().find((s) => s.home) ?? null,
    tenantOf: (id: string) => row(id)?.tenant ?? null,
    people: (): Account[] => {
      const spaces = list();
      return book.accounts().map(({ id, kind, name, organization, fixed, signedIn }) => ({
        ...{ id, kind, name, organization, fixed },
        azure: signedIn && !spaces.some((s) => s.account === id && s.azure === 'expired') ? 'ok' : 'expired',
      }));
    },
    waiting: () => [...running.values()].reduce((sum, r) => sum + r.waiting, 0),

    start() {
      clearUp();
      for (const space of book.spaces()) open(space);
      for (const account of book.accounts())
        if (account.name === NAMELESS && !(account.fixed && given?.env.ADO_TOKEN))
          accounts.learnName(account.id).then((learnt) => learnt && changed());
    },
    async fetch(id: string, request: Request, path: string): Promise<Response> {
      await restarting.get(id);
      const now = running.get(id);
      if (now?.launched) return now.launched.fetch(request, path);
      if (now) return refused('Your Azure sign-in has expired', 503);
      return row(id) ? refused('This space is starting', 503) : refused('That space is no longer here', 404);
    },

    /** Counts someone who listens to a space, and who looks at it when `watching`. */
    listen(id: string, watching: boolean) {
      listeners++;
      if (watching) watchers.set(id, (watchers.get(id) ?? 0) + 1);
      const tell = () => {
        for (const [space, { launched }] of running) launched?.attend((watchers.get(space) ?? 0) > 0);
      };
      tell();
      return () => {
        listeners--;
        if (watching) watchers.set(id, (watchers.get(id) ?? 1) - 1);
        tell();
      };
    },

    async add({ account, organization, project }: NewSpace): Promise<Space> {
      const name = organizationName(organization);
      if (!name) throw new AccountError('That is not the name of an organization', 400);
      const [found] = await accounts.organizations(account, name);
      const chosen = found?.name === name ? found.projects.find((p) => p.id === project) : null;
      if (!found || !chosen) throw new AccountError('That account cannot open that project', 404);
      const same = book
        .spaces()
        .find(
          (s) =>
            s.account === account &&
            s.organization === name &&
            (s.projectId ?? s.project) === (s.projectId ? project : chosen.name),
        );
      if (same) throw new AccountError(`${same.name} is already here`, 409);
      const id = newId();
      const first = book.spaces().length === 0;
      const space = keep({
        ...{ id, account, name: chosen.name, organization: name, tenant: found.tenant, projectId: project },
        ...{
          project: chosen.name,
          folder: first ? join('projects', project) : join('spaces', id),
          fixed: false,
        },
      });
      open(space);
      changed();
      return listed(space);
    },
    rename(id: string, name: string): Space {
      const space = row(id);
      const text = name.replace(/\s+/g, ' ').trim().slice(0, LONGEST_NAME);
      if (!space) throw new AccountError('That space is no longer here', 404);
      if (!text) throw new AccountError('Enter a name', 400);
      book.saveSpace({ ...space, name: text });
      changed();
      return listed({ ...space, name: text });
    },
    async remove(id: string) {
      const space = row(id);
      if (!space) return;
      if (space.fixed) throw new AccountError('That space belongs to the server', 409);
      book.removeSpace(id);
      await close(id);
      await rm(join(dir, space.folder), { recursive: true, force: true });
      if (!book.spaces().some((s) => s.account === space.account)) await accounts.forget(space.account);
      changed();
    },
    async signOut(account: string) {
      await accounts.signOut(account);
      await restart(account);
    },
    async stop() {
      stopped = true;
      accounts.stop();
      await Promise.all([...running.keys()].map(close));
    },
  };
}

const HUES = 8;

/** Follows from the ids in their order alone, so every device shows a space in the same colour. */
function huesOf(spaces: { id: string }[]): Map<string, number> {
  const hues = new Map<string, number>();
  const used = Array.from({ length: HUES }, () => 0);
  for (const { id } of spaces) {
    const wanted = [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % HUES;
    const from = Array.from({ length: HUES }, (_, i) => (wanted + i) % HUES);
    const hue = from.find((h) => used[h] === Math.min(...used)) ?? wanted;
    used[hue] = (used[hue] ?? 0) + 1;
    hues.set(id, hue);
  }
  return hues;
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
