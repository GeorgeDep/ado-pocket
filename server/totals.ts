import type { LineTotal } from '../shared/types';
import type { RawPr } from './ado/raw';
import { ensureCommits, lineTotal } from './git';
import { mapLimited } from './limited';

const CONCURRENCY = 5;

export type Totals = ReturnType<typeof createTotals>;

const ends = (pr: RawPr) => ({
  head: pr.lastMergeSourceCommit?.commitId ?? '',
  target: pr.lastMergeTargetCommit?.commitId ?? '',
});
// Azure DevOps keeps an update's merge base when only the target branch moves on.
const version = (pr: RawPr) => `${pr.pullRequestId} ${pr.targetRefName} ${ends(pr).head}`;

const report = (e: Error) => console.error('counting lines failed:', e.message);

export function createTotals() {
  const known = new Map<string, LineTotal>();

  async function countIn(repoId: string, prs: RawPr[]) {
    await ensureCommits(repoId, [...new Set(prs.flatMap((pr) => Object.values(ends(pr))))]);
    await mapLimited(prs, CONCURRENCY, async (pr) => {
      const { target, head } = ends(pr);
      await lineTotal(repoId, target, head).then((total) => known.set(version(pr), total), report);
    });
  }

  return {
    of: (pr: RawPr): LineTotal | null => known.get(version(pr)) ?? null,
    async count(prs: RawPr[]): Promise<boolean> {
      const before = known.size;
      const missing = prs.filter((pr) => ends(pr).head && ends(pr).target && !known.has(version(pr)));
      const byRepo = Map.groupBy(missing, (pr) => pr.repository.id);
      await Promise.all([...byRepo].map(([repoId, group]) => countIn(repoId, group).catch(report)));
      return known.size > before;
    },
  };
}
