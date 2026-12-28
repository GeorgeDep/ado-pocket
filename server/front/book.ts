import { join } from 'node:path';
import { keyValues, openDatabase } from '../database';

export type AccountRow = {
  id: string;
  kind: 'microsoft' | 'token';
  name: string;
  /** Where the Azure CLI keeps its sign-in, or null for the one this process has. */
  folder: string | null;
  organization: string | null;
  fixed: boolean;
  signedIn: boolean;
};
export type SpaceRow = {
  id: string;
  account: string;
  name: string;
  organization: string;
  tenant: string | null;
  projectId: string | null;
  project: string;
  folder: string;
  home: boolean;
  fixed: boolean;
};

/** Access tokens, which a server keeps in its database and the Mac app in the Keychain. */
export type Vault = {
  get(account: string): string | null;
  set(account: string, token: string): void;
  drop(account: string): void;
};

type Stored<T> = { [K in keyof T]: T[K] extends boolean ? number : T[K] };
export type Book = ReturnType<typeof openBook>;

export function openBook(dir: string) {
  const db = openDatabase(join(dir, 'spaces'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, folder TEXT, organization TEXT,
      fixed INTEGER NOT NULL, signed_in INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL,
      organization TEXT NOT NULL, tenant TEXT, project_id TEXT, project TEXT NOT NULL, folder TEXT NOT NULL,
      home INTEGER NOT NULL, fixed INTEGER NOT NULL, added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, value TEXT NOT NULL
    );
  `);

  return {
    ...keyValues(db),
    accounts: (): AccountRow[] =>
      db
        .query<Stored<AccountRow>, []>(
          'SELECT id, kind, name, folder, organization, fixed, signed_in AS signedIn FROM accounts ORDER BY rowid',
        )
        .all()
        .map((r) => ({ ...r, fixed: r.fixed === 1, signedIn: r.signedIn === 1 })) as AccountRow[],
    saveAccount(a: AccountRow) {
      db.query(
        `INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, name = excluded.name, folder = excluded.folder,
         organization = excluded.organization, fixed = excluded.fixed, signed_in = excluded.signed_in`,
      ).run(a.id, a.kind, a.name, a.folder, a.organization, a.fixed, a.signedIn);
    },
    removeAccount(id: string) {
      db.query('DELETE FROM accounts WHERE id = ?').run(id);
    },

    spaces: (): SpaceRow[] =>
      db
        .query<Stored<SpaceRow>, []>(
          `SELECT id, account, name, organization, tenant, project_id AS projectId, project, folder, home, fixed
           FROM spaces ORDER BY home DESC, added_at, rowid`,
        )
        .all()
        .map((r) => ({ ...r, home: r.home === 1, fixed: r.fixed === 1 })),
    saveSpace(s: SpaceRow) {
      db.query(
        `INSERT INTO spaces VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET account = excluded.account, name = excluded.name,
         organization = excluded.organization, tenant = excluded.tenant, project_id = excluded.project_id,
         project = excluded.project`,
      ).run(
        ...([s.id, s.account, s.name, s.organization, s.tenant, s.projectId, s.project] as const),
        ...([s.folder, s.home, s.fixed, Date.now()] as const),
      );
    },
    removeSpace(id: string) {
      db.query('DELETE FROM spaces WHERE id = ?').run(id);
    },

    vault: {
      get: (account) =>
        db.query<{ value: string }, [string]>('SELECT value FROM tokens WHERE account = ?').get(account)
          ?.value ?? null,
      set(account, token) {
        db.query(
          'INSERT INTO tokens VALUES (?, ?) ON CONFLICT (account) DO UPDATE SET value = excluded.value',
        ).run(account, token);
      },
      drop(account) {
        db.query('DELETE FROM tokens WHERE account = ?').run(account);
      },
    } satisfies Vault,

    close: () => db.close(),
  };
}

export function memoryVault(given: Record<string, string> = {}): Vault {
  const tokens = new Map(Object.entries(given));
  return {
    get: (account) => tokens.get(account) ?? null,
    set: (account, token) => void tokens.set(account, token),
    drop: (account) => void tokens.delete(account),
  };
}
