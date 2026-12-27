import { afterAll, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { precedes } from '../server/pipelines/map';
import { changesBetween, createWaiting } from '../server/pipelines/waiting';
import type { Environment, RunChange, RunSummary } from '../shared/types';
import { root } from './env';
import { workingCopy } from './fixture-repo';

const errors = spyOn(console, 'error').mockImplementation(() => {});
afterAll(() => errors.mockRestore());

let made = 0;
function repository() {
  const repoId = `history-${++made}`;
  const copy = workingCopy(join(root, repoId));
  const start = copy.change('Start');
  const between = async (from: string, to: string) =>
    (await changesBetween({ repoId, from, to })).map((c) => (c.pr ? `#${c.pr} ${c.subject}` : c.subject));
  const branch = (name: string, from = 'main') => copy.git('checkout', '-q', '-b', name, from);
  const on = (name: string) => copy.git('checkout', '-q', name);
  return { ...copy, start, between, branch, on };
}

test('lists squashed and merged pull requests once, and what came without one', async () => {
  const { start, change, merge, branch, on, between } = repository();
  change('Merged PR 1: Squashed');
  branch('topic');
  change('First half');
  change('Second half');
  on('main');
  change('Pushed to main');
  merge('topic', 'Merged PR 2: Merged');
  branch('named');
  change('Details');
  on('main');
  const head = merge('named', 'Merge pull request 90 from named into main');
  expect(await between(start, head)).toEqual([
    '#90 Finished earlier',
    '#2 Merged',
    'Pushed to main',
    '#1 Squashed',
  ]);
});

test('finds the pull requests that arrive through a merge', async () => {
  const { start, change, merge, branch, on, between } = repository();
  branch('release');
  change('Merged PR 3: Into the release');
  change('Pushed to the release');
  branch('topic');
  change('Detail');
  on('release');
  merge('topic', 'Merged PR 4: Also into the release');
  on('main');
  const plain = merge('release', "Merge branch 'release'");
  expect(await between(start, plain)).toEqual([
    '#4 Also into the release',
    'Pushed to the release',
    '#3 Into the release',
  ]);
  on('release');
  change('Merged PR 5: Later');
  change('Pushed later');
  on('main');
  const asked = merge('release', 'Merged PR 6: Release into main');
  expect(await between(plain, asked)).toEqual(['#6 Release into main', '#5 Later']);
});

test('counts nothing that the later environment is ahead with or has already', async () => {
  const { git, start, change, merge, branch, on, between } = repository();
  const fix = change('Merged PR 7: Fix the totals');
  const main = change('Merged PR 8: Something new');
  expect(await between(main, start)).toEqual([]);

  branch('hotfix', start);
  change('Only in production');
  git('cherry-pick', '--allow-empty', fix);
  const picked = git('rev-parse', 'HEAD');
  expect(await between(picked, main)).toEqual(['#8 Something new']);

  branch('shared', start);
  const shared = change('Shared fix');
  on('main');
  const both = merge('shared', 'Merged PR 9: Shared fix');
  branch('production', main);
  const production = merge('shared', 'Merged PR 10: Shared fix, now');
  expect(shared).not.toBe(production);
  expect(await between(production, both)).toEqual([]);
});

test('compares tags with commits, and fails on a commit that is gone', async () => {
  const { git, start, change, between } = repository();
  const head = change('Merged PR 11: Tagged');
  git('tag', '-a', '-m', '1.0.0', '1.0.0', head);
  const tag = git('rev-parse', '1.0.0');
  expect(tag).not.toBe(head);
  expect(await between(start, tag)).toEqual(['#11 Tagged']);
  expect(await between(tag, head)).toEqual([]);
  await expect(between(start, 'd'.repeat(40))).rejects.toThrow('fetch failed');
});

test('pairs environments that share a prefix', () => {
  expect(precedes('test', 'prod')).toBe(true);
  expect(precedes('eu-test', 'eu-prod')).toBe(true);
  expect(precedes('eu-test', 'prod')).toBe(false);
  expect(precedes('test', 'eu-prod')).toBe(false);
  expect(precedes('prod', 'test')).toBe(false);
  expect(precedes('sandbox', 'prod')).toBe(false);
});

const environment = (name: string, live: Record<number, string | null>): Environment => ({
  id: 1,
  name,
  deployments: Object.entries(live).map(([id, sha]) => {
    const pipeline = { id: Number(id), name: `p${id}`, repoId: `repo-${id}` };
    return {
      pipeline,
      live: sha ? ({ sha, pipeline } as RunSummary) : null,
      liveAt: null,
      latest: null,
      waiting: [],
    };
  }),
});
const waits = (environments: Environment[]) =>
  Object.fromEntries(
    environments.flatMap((e) =>
      e.deployments.map((d) => [`${e.name} ${d.pipeline.name}`, d.waiting[0]?.subject ?? null]),
    ),
  );
const all = new Set([1, 2]);
const named = (subject: string): RunChange[] => [{ sha: 's', subject, author: '', pr: null, link: null }];

test('compares each pipeline with the nearest environment it deploys to before', async () => {
  const find = async (p: { from: string; to: string }) => named(`${p.from}..${p.to}`);
  const waiting = createWaiting(() => {}, find);
  const environments = [
    environment('dev', { 1: 'd1', 2: 'd2' }),
    environment('test', { 1: 't1' }),
    environment('prod', { 1: 'p1', 2: 'p2' }),
    environment('eu-test', { 1: 'e1', 2: null }),
    environment('eu-prod', { 1: null, 2: 'f2' }),
  ];
  expect(waits(await waiting(environments, all))).toEqual({
    'dev p1': null,
    'dev p2': null,
    'test p1': 't1..d1',
    'prod p1': 'p1..t1',
    'prod p2': 'p2..d2',
    'eu-test p1': null,
    'eu-test p2': null,
    'eu-prod p1': null,
    'eu-prod p2': null,
  });
  expect(waits(await waiting(environments, new Set([2])))['prod p1']).toBeNull();
});

test('answers without a slow clone, tells when it is there, and leaves out what fails', async () => {
  const cloned = Promise.withResolvers<RunChange[]>();
  const arrived = Promise.withResolvers<void>();
  let asked = 0;
  const waiting = createWaiting(arrived.resolve, async (p) => {
    asked++;
    if (p.repoId === 'repo-1') return cloned.promise;
    throw new Error('gone');
  });
  const environments = [environment('test', { 1: 'a', 2: 'b' }), environment('prod', { 1: 'c', 2: 'd' })];
  const started = Date.now();
  expect(waits(await waiting(environments, all))['prod p1']).toBeNull();
  expect(Date.now() - started).toBeLessThan(2000);
  cloned.resolve(named('Late'));
  await arrived.promise;
  const found = waits(await waiting(environments, all));
  expect(found['prod p1']).toBe('Late');
  expect(found['prod p2']).toBeNull();
  expect(asked).toBe(2);
});
