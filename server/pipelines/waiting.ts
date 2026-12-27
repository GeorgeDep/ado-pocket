import type { Environment, RunChange } from '../../shared/types';
import { repositories } from '../ado/api';
import { type Commit, commitsBetween } from '../git';
import { mapLimited } from '../limited';
import { readableSubject } from './ado';
import { precedes, runChange } from './map';

const CONCURRENCY = 8;
const WITHIN_MS = 500;
const RETRY_MS = 60_000;

type Pair = { repoId: string; from: string; to: string };

/** A pull request stands for the commits it brought, unless those are live already. */
function pick(commits: Commit[], changes: RunChange[]): RunChange[] {
  const known = new Map(commits.map((c, i) => [c.sha, { ...c, pr: changes[i]?.pr ?? null }]));
  const reached = new Set<string>();
  const kept = new Set<string>();

  function walk(tip: string, inPr: boolean): boolean {
    const line = [];
    for (let c = known.get(tip); c && !reached.has(c.sha); c = known.get(c.parents[0] ?? '')) {
      reached.add(c.sha);
      line.push(c);
    }
    let brings = false;
    for (const { sha, parents, pr, copied } of line.reverse()) {
      const merged = parents.slice(1);
      const isMerge = merged.length > 0;
      const waits = isMerge ? merged.map((p) => walk(p, inPr || pr !== null)).includes(true) : !copied;
      if (waits && (pr !== null || !(inPr || isMerge))) kept.add(sha);
      brings ||= waits;
    }
    return brings;
  }

  walk(commits[0]?.sha ?? '', false);
  const listed = changes.filter((c) => kept.has(c.sha));
  return listed.filter((c, i) => c.pr === null || listed.findIndex((other) => other.pr === c.pr) === i);
}

export async function changesBetween({ repoId, from, to }: Pair): Promise<RunChange[]> {
  const [commits, repos] = await Promise.all([commitsBetween(repoId, from, to), repositories()]);
  const changes = await mapLimited(commits, CONCURRENCY, async (c) =>
    runChange(
      { id: c.sha, message: await readableSubject(c.subject), author: { displayName: c.author } },
      repos.get(repoId),
    ),
  );
  return pick(commits, changes);
}

function pairOf(environments: Environment[], later: string, pipeline: number): Pair | null {
  const liveIn = (e: Environment | undefined) => e?.deployments.find((d) => d.pipeline.id === pipeline)?.live;
  const deploys = (e: Environment) => e.deployments.some((d) => d.pipeline.id === pipeline);
  const here = liveIn(environments.find((e) => e.name === later));
  const before = liveIn(environments.findLast((e) => precedes(e.name, later) && deploys(e)));
  if (!here || !before || here.sha === before.sha) return null;
  const { repoId } = here.pipeline;
  return before.pipeline.repoId === repoId ? { repoId, from: here.sha, to: before.sha } : null;
}

export function createWaiting(arrived: () => void, find = changesBetween) {
  const found = new Map<string, RunChange[]>();
  const failed = new Map<string, number>();
  const busy = new Map<string, Promise<void>>();
  const key = (p: Pair) => `${p.repoId} ${p.from} ${p.to}`;
  const isSettled = (p: Pair) => found.has(key(p)) || Date.now() - (failed.get(key(p)) ?? 0) < RETRY_MS;

  async function search(pairs: Pair[], asked: number) {
    const before = found.size;
    for (const pair of pairs) {
      if (isSettled(pair)) continue;
      try {
        found.set(key(pair), await find(pair));
      } catch (e) {
        failed.set(key(pair), Date.now());
        console.error('comparing environments failed:', (e as Error).message);
      }
    }
    if (found.size > before && Date.now() - asked >= WITHIN_MS) arrived();
  }

  function queue(repoId: string, pairs: Pair[]): Promise<void> {
    const asked = Date.now();
    const job = (busy.get(repoId) ?? Promise.resolve()).then(() => search(pairs, asked));
    busy.set(repoId, job);
    return job;
  }

  return async (environments: Environment[], hosted: Set<number>): Promise<Environment[]> => {
    const paired = environments.map((e) => ({
      ...e,
      deployments: e.deployments.map((d) => ({
        d,
        pair: hosted.has(d.pipeline.id) ? pairOf(environments, e.name, d.pipeline.id) : null,
      })),
    }));
    const missing = paired.flatMap((e) =>
      e.deployments.flatMap(({ pair }) => (pair && !isSettled(pair) ? [pair] : [])),
    );
    if (missing.length > 0) {
      const searches = [...Map.groupBy(missing, (p) => p.repoId)].map(([repoId, pairs]) =>
        queue(repoId, pairs),
      );
      await Promise.race([Promise.all(searches), Bun.sleep(WITHIN_MS)]);
    }
    return paired.map((e) => ({
      ...e,
      deployments: e.deployments.map(({ d, pair }) => ({
        ...d,
        waiting: (pair && found.get(key(pair))) ?? [],
      })),
    }));
  };
}
