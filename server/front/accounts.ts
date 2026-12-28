import { mkdirSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AzureOrganization, SignInAnswer, SignInPrompt } from '../../shared/types';
import { cliInstalled, createAzureCli } from '../azure-cli';
import type { AccountRow, Book, Vault } from './book';
import { newId } from './ids';
import { AccountError, type Opener, organizations, tokenOwner } from './organizations';

const ANSWER_WITHIN_MS = 20_000;
const MOST_ATTEMPTS = 8;

type Attempt = {
  account: string | null;
  here: boolean;
  prompt: Promise<SignInPrompt>;
  answer: Promise<SignInAnswer>;
  stop: AbortController;
};
type Deps = {
  dir: string;
  book: Book;
  vault: Vault;
  /** The access token in the settings of the server, which only its fixed account uses. */
  fixedToken: string | null;
  /** Done once the spaces of the account run with the new sign-in. */
  onSignedIn: (account: string) => Promise<void>;
};

export type Accounts = ReturnType<typeof createAccounts>;

export function createAccounts({ dir, book, vault, fixedToken, onSignedIn }: Deps) {
  const attempts = new Map<string, Attempt>();
  const find = (id: string) => book.accounts().find((a) => a.id === id) ?? null;
  const folderOf = (id: string) => join('accounts', id);
  const cliOf = (folder: string | null) => createAzureCli(folder === null ? undefined : join(dir, folder));
  const tokenOf = (a: AccountRow) => (a.fixed ? fixedToken : vault.get(a.id));

  function openerOf(id: string): Opener {
    const account = find(id);
    if (!account) throw new AccountError('That account is no longer here');
    if (account.kind === 'microsoft') return { cli: cliOf(account.folder) };
    const token = tokenOf(account);
    if (!token || !account.organization) throw new AccountError('Enter the access token again');
    return { organization: account.organization, token };
  }

  /** Someone who signs in as a person already here renews that sign-in, so nobody is listed twice. */
  async function settle(account: AccountRow | null, folder: string): Promise<string> {
    if (account) {
      const name = account.fixed ? null : await cliOf(account.folder).person();
      book.saveAccount({ ...account, name: name ?? account.name, signedIn: true });
      return account.id;
    }
    const name = (await cliOf(folder).person()) ?? 'Microsoft';
    const same = book.accounts().find((a) => a.kind === 'microsoft' && a.folder !== null && a.name === name);
    if (same?.folder) {
      await rm(join(dir, same.folder), { recursive: true, force: true });
      await rename(join(dir, folder), join(dir, same.folder));
      book.saveAccount({ ...same, signedIn: true });
      return same.id;
    }
    const id = folder.split('/').at(-1) as string;
    book.saveAccount({
      ...{ id, kind: 'microsoft', name, folder, organization: null, fixed: false, signedIn: true },
    });
    return id;
  }

  async function signIn(options: {
    account: string | null;
    tenant: string | null;
    here: boolean;
  }): Promise<SignInPrompt> {
    const { here } = options;
    const account = options.account ? find(options.account) : null;
    if (options.account && !account) throw new AccountError('That account is no longer here');
    if (account?.kind === 'token')
      throw new AccountError('Azure DevOps no longer accepts the access token', 409);
    if (!cliInstalled()) throw new AccountError('The Azure CLI is not installed');
    const underway = [...attempts.values()].find(
      (a) => account && a.account === account.id && a.here === here,
    );
    if (underway) return underway.prompt;

    const id = newId();
    const folder = account ? account.folder : folderOf(id);
    if (!account) {
      mkdirSync(join(dir, folder as string), { recursive: true, mode: 0o700 });
      const [oldest] = attempts;
      if (oldest && attempts.size >= MOST_ATTEMPTS) giveUp(oldest[0]);
    }
    const cli = cliOf(folder);
    const stop = new AbortController();
    const started = (async () => {
      const tenant = options.tenant ?? (account ? await cli.currentTenant() : null);
      if (here) return { shown: { url: '', code: '' }, done: cli.signInWithBrowser(tenant, stop.signal) };
      const { prompt, done } = cli.signInWithCode(tenant, stop.signal);
      return { shown: await prompt, done };
    })();
    const prompt = started.then(({ shown }) => ({ id, ...shown }));
    const answer = started
      .then(async ({ done }): Promise<SignInAnswer> => {
        await done;
        stop.signal.throwIfAborted();
        const id = await settle(account, folder as string);
        await onSignedIn(id);
        return { state: 'done', account: id };
      })
      .catch(async (): Promise<SignInAnswer> => {
        if (!account) await rm(join(dir, folder as string), { recursive: true, force: true });
        return { state: 'failed' };
      });
    const attempt: Attempt = { account: account?.id ?? null, here, prompt, answer, stop };
    attempts.set(id, attempt);
    answer.then(() => {
      attempt.account = null;
    });
    prompt.catch(() => attempts.delete(id));
    return prompt;
  }

  function giveUp(id: string) {
    attempts.get(id)?.stop.abort();
    attempts.delete(id);
  }

  return {
    find,
    tokenOf,
    signIn,
    giveUp,
    async answer(id: string): Promise<SignInAnswer> {
      const attempt = attempts.get(id);
      if (!attempt) return { state: 'failed' };
      const waiting = Bun.sleep(ANSWER_WITHIN_MS).then((): SignInAnswer => ({ state: 'waiting' }));
      return Promise.race([attempt.answer, waiting]);
    },

    async learnName(id: string): Promise<boolean> {
      const account = find(id);
      if (account?.kind !== 'microsoft' || !cliInstalled()) return false;
      const name = await cliOf(account.folder).person();
      const now = find(id);
      if (name && now) book.saveAccount({ ...now, name });
      return Boolean(name && now);
    },

    organizations: (id: string, named: string | null): Promise<AzureOrganization[]> =>
      organizations(openerOf(id), named),

    async addToken(organization: string, token: string): Promise<string> {
      const [found] = await organizations({ organization, token }, null);
      const name = (await tokenOwner(organization, token)) ?? found?.name ?? organization;
      const id = newId();
      book.saveAccount({
        ...{ id, kind: 'token', name, folder: null, organization, fixed: false, signedIn: true },
      });
      vault.set(id, token);
      return id;
    },
    async renewToken(id: string, token: string) {
      const account = find(id);
      if (!account?.organization || account.kind !== 'token' || account.fixed)
        throw new AccountError('That account has no access token here');
      const { organization } = account;
      await organizations({ organization, token }, null);
      const name = (await tokenOwner(organization, token)) ?? account.name;
      vault.set(id, token);
      book.saveAccount({ ...account, name, signedIn: true });
      await onSignedIn(id);
    },

    /** Drops the sign-in and keeps the account, so its spaces wait for the next one. */
    async signOut(id: string) {
      const account = find(id);
      if (!account || account.fixed) throw new AccountError('That account belongs to the server');
      book.saveAccount({ ...account, signedIn: false });
      vault.drop(id);
      if (account.folder !== null && cliInstalled()) await cliOf(account.folder).signOut();
    },
    async forget(id: string) {
      const account = find(id);
      if (!account || account.fixed) return;
      vault.drop(id);
      book.removeAccount(id);
      if (account.folder === null) return;
      if (cliInstalled()) await cliOf(account.folder).signOut();
      await rm(join(dir, account.folder), { recursive: true, force: true });
    },
    stop() {
      for (const id of attempts.keys()) giveUp(id);
    },
  };
}
