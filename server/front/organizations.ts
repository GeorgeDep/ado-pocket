import type { AzureOrganization } from '../../shared/types';
import { type AzureCli, basic, SignInNeeded } from '../azure-cli';

/** What opens Azure DevOps: a Microsoft sign-in, or an access token for one organization. */
export type Opener = { cli: AzureCli } | { organization: string; token: string };
type Page<T> = { value: T[] };

const DEVOPS = process.env.AZURE_DEVOPS_URL ?? 'https://dev.azure.com';
const PROFILES = process.env.AZURE_PROFILES_URL ?? 'https://app.vssps.visualstudio.com';
const NO_TENANT = '00000000-0000-0000-0000-000000000000';
/** Azure DevOps allows no other names, and none that are longer. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/i;

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 = 502,
  ) {
    super(message);
  }
}

export const organizationUrl = (name: string) => `${DEVOPS}/${name}`;

export function organizationName(typed: string): string | null {
  const text = typed.trim().replace(/^https?:\/\/(?:[^/@]*@)?/i, '');
  const [host = '', first = ''] = text.split('/');
  const name = /^dev\.azure\.com$/i.test(host) ? first : host.replace(/\.visualstudio\.com$/i, '');
  return NAME.test(name) ? name : null;
}

async function get<T>(url: string, authorization: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Authorization: authorization,
      Accept: 'application/json',
      'X-TFS-FedAuthRedirect': 'Suppress',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  if ([203, 302, 401].includes(response.status)) throw new SignInNeeded('Sign in with Microsoft again');
  if (!response.ok) throw new AccountError(`Azure DevOps returned an error (${response.status})`);
  return response.json() as Promise<T>;
}

async function tenantOf(organization: string): Promise<string | null> {
  const response = await fetch(`${organizationUrl(organization)}/_apis/connectionData`, {
    headers: { 'X-TFS-FedAuthRedirect': 'Suppress' },
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) throw new AccountError(`There is no organization called ${organization}`);
  const tenant = response.headers.get('x-vss-resourcetenant');
  return tenant && tenant !== NO_TENANT ? tenant : null;
}

async function projects(name: string, authorization: string): Promise<AzureOrganization['projects']> {
  const { value } = await get<Page<{ id: string; name: string; state: string }>>(
    `${organizationUrl(name)}/_apis/projects?$top=1000&api-version=7.1`,
    authorization,
  );
  return value
    .filter((p) => p.state === 'wellFormed')
    .map((p) => ({ id: p.id, name: p.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

async function reachable(cli: AzureCli, name: string): Promise<AzureOrganization> {
  const tenant = await tenantOf(name);
  try {
    const { value } = await cli.accessToken(tenant);
    return { name, tenant, signIn: false, projects: await projects(name, `Bearer ${value}`) };
  } catch (e) {
    if (e instanceof SignInNeeded) return { name, tenant, signIn: true, projects: [] };
    throw e;
  }
}

async function namesIn(cli: AzureCli, tenant: string): Promise<string[]> {
  const authorization = `Bearer ${(await cli.accessToken(tenant)).value}`;
  const { id } = await get<{ id: string }>(
    `${PROFILES}/_apis/profile/profiles/me?api-version=7.1`,
    authorization,
  );
  const accounts = await get<Page<{ accountName: string }>>(
    `${PROFILES}/_apis/accounts?memberId=${id}&api-version=7.1`,
    authorization,
  );
  return accounts.value.map((a) => a.accountName);
}

export async function organizations(opener: Opener, named: string | null): Promise<AzureOrganization[]> {
  if ('token' in opener) {
    const { organization: name, token } = opener;
    try {
      return [{ name, tenant: null, signIn: false, projects: await projects(name, basic(token)) }];
    } catch (e) {
      if (e instanceof SignInNeeded) throw new AccountError(`${name} does not accept that access token`, 400);
      throw e;
    }
  }
  const { cli } = opener;
  if (named) return [await reachable(cli, named)];
  const tenants = await cli.tenants();
  if (tenants.length === 0) throw new SignInNeeded('Sign in with Microsoft again');
  const found = await Promise.allSettled(tenants.map((tenant) => namesIn(cli, tenant)));
  const names = [...new Set(found.flatMap((f) => (f.status === 'fulfilled' ? f.value : [])))].sort();
  const failed = found.find((f) => f.status === 'rejected');
  if (names.length === 0 && failed) throw failed.reason;
  const all = await Promise.allSettled(names.map((name) => reachable(cli, name)));
  return all.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : []));
}

/** Whose access token it is, or null when Azure DevOps does not say. */
export async function tokenOwner(organization: string, token: string): Promise<string | null> {
  const about = await get<{ authenticatedUser?: { providerDisplayName?: string } }>(
    `${organizationUrl(organization)}/_apis/connectionData?api-version=7.1-preview.1`,
    basic(token),
  ).catch(() => null);
  return about?.authenticatedUser?.providerDisplayName ?? null;
}
