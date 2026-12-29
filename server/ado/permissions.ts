import { ado } from './client';

const GIT = '2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87';
const BUILD = '33344d9c-fc72-4d6f-aba5-fa317101a7e9';
const AREAS = '83e28ad4-2d72-4ceb-97b0-c7726d5502c3';
const FRESH_MS = 10 * 60_000;

const permissions = {
  contribute: { securityNamespaceId: GIT, permissions: 4 },
  pushPastPolicies: { securityNamespaceId: GIT, permissions: 128 },
  editPrs: { securityNamespaceId: GIT, permissions: 16384 },
  bypassPolicies: { securityNamespaceId: GIT, permissions: 32768 },
  queueRuns: { securityNamespaceId: BUILD, permissions: 128 },
  stopRuns: { securityNamespaceId: BUILD, permissions: 512 },
  editTickets: { securityNamespaceId: AREAS, permissions: 32 },
};
export type Permission = keyof typeof permissions;
type Ask = { permission: Permission; token: string };

const known = new Map<string, { at: number; allowed: boolean }>();
export const forgetPermissions = () => known.clear();
const keyOf = ({ permission, token }: Ask) => `${permission} ${token}`;

export const branchToken = (projectId: string, repoId: string, branch: string) =>
  `repoV2/${projectId}/${repoId}/refs/heads/${branch
    .split('/')
    .map((part) => Buffer.from(part, 'utf16le').toString('hex'))
    .join('/')}`;

export const pipelineToken = (projectId: string, pipeline: { id: number; path?: string }) =>
  [projectId, ...(pipeline.path ?? '').split('\\').filter(Boolean), pipeline.id].join('/');

/** An area is named by the identifiers of all areas from the root of the project down to it. */
export const areaToken = (identifiers: string[]) =>
  identifiers.map((id) => `vstfs:///Classification/Node/${id}`).join(':');

export async function allowed(asks: Ask[], { refusable = false } = {}): Promise<boolean[]> {
  const different = [...new Map(asks.map((a) => [keyOf(a), a])).values()];
  const stale = different.filter((a) => Date.now() - (known.get(keyOf(a))?.at ?? 0) > FRESH_MS);
  if (stale.length > 0) {
    const { evaluations } = await ado<{ evaluations: { value: boolean }[] }>(
      '_apis/security/permissionevaluationbatch',
      {
        method: 'POST',
        refusable,
        body: {
          alwaysAllowAdministrators: false,
          evaluations: stale.map(({ permission, token }) => ({ ...permissions[permission], token })),
        },
      },
    );
    stale.forEach((a, i) => {
      known.set(keyOf(a), { at: Date.now(), allowed: evaluations[i]?.value === true });
    });
  }
  return asks.map((a) => known.get(keyOf(a))?.allowed ?? false);
}
