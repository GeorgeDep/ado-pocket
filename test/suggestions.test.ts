import { afterAll, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { branchToken, forgetPermissions } from '../server/ado/permissions';
import type { RawThread } from '../server/ado/raw';
import { suggestionBlock, suggestionsIn } from '../shared/suggestions';
import type { PrDetail, Suggestion, Token } from '../shared/types';
import { ado, origin, root } from './env';
import { ana, lee, REPO } from './fake-ado';
import { harness } from './harness';

const PR = 102;
const BRANCH = 'fix/mine';
const PROJECT = '11111111-1111-4111-8111-111111111111';

const { cookie, request, close } = harness('suggestions');
const untouched = structuredClone({
  pr: ado.state.prs.get(PR),
  iterations: ado.state.iterations.get(PR),
  branches: ado.state.branches,
  threads: ado.state.threads.get(PR),
});
afterAll(() => {
  Object.assign(ado.state.prs.get(PR) ?? {}, untouched.pr);
  ado.state.iterations.set(PR, untouched.iterations ?? []);
  ado.state.threads.set(PR, untouched.threads ?? []);
  ado.state.branches = untouched.branches;
  git(
    'update-ref',
    `refs/heads/${BRANCH}`,
    untouched.branches.get(`${REPO} refs/heads/${BRANCH}`)?.objectId ?? '',
  );
  close();
});
beforeEach(() => {
  Object.assign(ado.state.prs.get(PR) ?? {}, { status: 'active' });
  ado.state.denied.clear();
  ado.state.policies = [];
  ado.state.threads.set(PR, []);
  ado.state.writes.length = 0;
  forgetPermissions();
});

const send = (method: string, path: string, body?: unknown) =>
  request(`/api/prs/${PR}${path}`, {
    method,
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const listed = async () => (await (await send('GET', '/suggestions')).json()) as Suggestion[];
const only = async () => {
  const [first, ...rest] = await listed();
  if (!first || rest.length > 0) throw new Error('expected one suggestion');
  return first;
};
const apply = async (s: Suggestion): Promise<{ status: number; error?: string }> => {
  const res = await send('POST', `/suggestions/${s.id}/apply`);
  const { error } = (await res.json()) as { error?: string };
  return { status: res.status, error };
};
const text = (lines: Token[][]) => lines.map((l) => l.map((t) => t[0]).join(''));
const pushes = () => ado.state.writes.filter((w) => w.path.endsWith('/pushes'));
const git = (...args: string[]) => Bun.spawnSync(['git', '-C', join(root, REPO), ...args]).stdout;
const fileNow = (path: string) => git('show', `${BRANCH}:${path}`).toString();

function suggest(path: string, start: number, end: number, content: string, side = 'right'): RawThread {
  const thread = ado.addThread(PR, ana, content);
  const latest = ado.state.iterations.get(PR)?.at(-1)?.id ?? 0;
  thread.threadContext = {
    filePath: `/${path}`,
    [`${side}FileStart`]: { line: start, offset: 1 },
    [`${side}FileEnd`]: { line: end, offset: 200 },
  };
  thread.pullRequestThreadContext = {
    iterationContext: { firstComparingIteration: latest, secondComparingIteration: latest },
  };
  return thread;
}

test('reads suggestion blocks the way they are shown', () => {
  expect(suggestionsIn('Try\n```suggestion\r\na\r\n\r\n```\nor\n~~~ suggestion\n~~~')).toEqual([
    { line: 2, end: 5, lines: ['a', ''] },
    { line: 7, end: 8, lines: [] },
  ]);
  const code = 'a\n```sh\nrun\n```';
  expect(suggestionsIn(suggestionBlock(code))).toEqual([{ line: 1, end: 6, lines: code.split('\n') }]);
  expect(suggestionsIn('```md\n```suggestion\nx\n```\n')).toEqual([]);
  expect(suggestionsIn('```suggestion\nnever closed')).toEqual([]);
});

test('commits a suggestion to the source branch and marks its thread as fixed', async () => {
  const before = fileNow('src/values.ts');
  const thread = suggest('src/values.ts', 7, 7, suggestionBlock('export const value7 = 77;'));
  const shown = await only();
  expect(shown).toMatchObject({ thread: thread.id, comment: 1, line: 1, canApply: true });
  expect(text(shown.before)).toEqual(['export const value7 = 7;']);
  expect(text(shown.after)).toEqual(['export const value7 = 77;']);
  expect(shown.after[0]).toContainEqual(['77', 'c', 1]);

  const head = ado.state.prs.get(PR)?.lastMergeSourceCommit?.commitId;
  expect(await apply(shown)).toEqual({ status: 200 });
  expect(pushes()[0]?.body).toMatchObject({
    refUpdates: [{ name: `refs/heads/${BRANCH}`, oldObjectId: head }],
    commits: [
      { comment: 'Apply suggestion to src/values.ts', changes: [{ item: { path: '/src/values.ts' } }] },
    ],
  });
  expect(fileNow('src/values.ts')).toBe(before.replace('value7 = 7;', 'value7 = 77;'));
  expect(thread.status).toBe('fixed');
  expect((await only()).canApply).toBe(false);
});

test.each([
  ['Windows line endings', 'a\r\nb\r\nc\r\n', 'B\nB2', 'a\r\nB\r\nB2\r\nc\r\n'],
  ['a byte order mark', '\uFEFFa\nb\nc\n', 'é ü 漢字', '\uFEFFa\né ü 漢字\nc\n'],
  ['no newline at the end', 'a\nb', 'B', 'a\nB'],
  ['a last line that goes away', 'a\r\nb', null, 'a\r\n'],
  ['lines that go away', 'a\nb\nc\n', null, 'a\nc\n'],
  ['a line that becomes empty', 'a\nb\nc\n', '', 'a\n\nc\n'],
  ['backticks', 'a\nb\nc\n', '```sh\nrun `x`\n```', 'a\n```sh\nrun `x`\n```\nc\n'],
])('changes only the suggested lines with %s', async (name, was, code, becomes) => {
  const path = `a folder/${name} ñ.txt`;
  ado.commit(BRANCH, [{ path, body: was }]);
  suggest(path, 2, 2, code === null ? '```suggestion\n```' : suggestionBlock(code));
  expect(await apply(await only())).toEqual({ status: 200 });
  expect(fileNow(path)).toBe(becomes);
});

test('changes the first line behind a byte order mark', async () => {
  ado.commit(BRANCH, [{ path: 'bom.txt', body: '\uFEFFa\nb\n' }]);
  suggest('bom.txt', 1, 1, suggestionBlock('A'));
  const shown = await only();
  expect(text(shown.before)).toEqual(['a']);
  expect(await apply(shown)).toEqual({ status: 200 });
  expect(fileNow('bom.txt')).toBe('\uFEFFA\nb\n');
});

test('leaves a file alone that is not UTF-8', async () => {
  ado.commit(BRANCH, [{ path: 'latin.txt', body: Buffer.from('caf\xe9\nb\n', 'latin1') }]);
  suggest('latin.txt', 2, 2, suggestionBlock('B'));
  expect((await only()).canApply).toBe(false);
});

test('overwrites nothing when the branch moved after the suggestion was shown', async () => {
  ado.commit(BRANCH, [{ path: 'moving.txt', body: 'a\nb\n' }]);
  const thread = suggest('moving.txt', 2, 2, suggestionBlock('B'));
  const shown = await only();
  ado.commit(BRANCH, [{ path: 'moving.txt', body: 'a\nsomeone else\n' }]);
  expect(await apply(shown)).toMatchObject({ status: 409, error: expect.stringContaining('has changed') });
  expect(pushes()).toEqual([]);
  expect(fileNow('moving.txt')).toBe('a\nsomeone else\n');
  expect(thread.status).toBe('active');
  expect(await only()).toMatchObject({ canApply: false, before: shown.before });
});

test('lets Azure DevOps refuse a push that races with another', async () => {
  ado.commit(BRANCH, [{ path: 'race.txt', body: 'a\n' }]);
  const thread = suggest('race.txt', 1, 1, suggestionBlock('A'));
  const shown = await only();
  ado.state.failNext = { path: /pushes$/, status: 409, message: 'TF401028: The reference has been updated.' };
  expect(await apply(shown)).toEqual({ status: 409, error: 'The reference has been updated.' });
  expect(thread.status).toBe('active');
});

test('follows lines that moved, and refuses lines that changed since the comment', async () => {
  ado.commit(BRANCH, [{ path: 'tracked.txt', body: 'a\nb\nc\n' }]);
  const thread = suggest('tracked.txt', 2, 2, suggestionBlock('B'));
  const original = { line: 2, offset: 1 };
  const nowAt = (line: number) => {
    thread.threadContext = {
      filePath: '/tracked.txt',
      rightFileStart: { line, offset: 1 },
      rightFileEnd: { line, offset: 2 },
    };
    Object.assign(thread.pullRequestThreadContext ?? {}, {
      trackingCriteria: {
        origFilePath: '/tracked.txt',
        origRightFileStart: original,
        origRightFileEnd: original,
      },
    });
  };
  ado.commit(BRANCH, [{ path: 'tracked.txt', body: 'new\na\nchanged\nc\n' }]);
  nowAt(3);
  const changed = await only();
  expect(text(changed.before)).toEqual(['b']);
  expect(changed.canApply).toBe(false);
  expect((await apply(changed)).status).toBe(409);

  ado.commit(BRANCH, [{ path: 'tracked.txt', body: 'new\na\nb\nc\n' }]);
  expect(await apply(await only())).toEqual({ status: 200 });
  expect(fileNow('tracked.txt')).toBe('new\na\nB\nc\n');
});

test('refuses a suggestion that was edited after it was shown', async () => {
  ado.commit(BRANCH, [{ path: 'edited.txt', body: 'a\n' }]);
  const thread = suggest('edited.txt', 1, 1, suggestionBlock('A'));
  const shown = await only();
  Object.assign(thread.comments[0] ?? {}, { content: suggestionBlock('something else') });
  expect((await apply(shown)).status).toBe(409);
  expect(pushes()).toEqual([]);
});

test('offers each of several suggestions, and none of them once one is applied', async () => {
  ado.commit(BRANCH, [{ path: 'several.txt', body: 'a\nb\n' }]);
  suggest('several.txt', 1, 2, `${suggestionBlock('one')}\nor\n${suggestionBlock('two')}`);
  const [one, two] = await listed();
  expect([one?.line, two?.line]).toEqual([1, 5]);
  expect(await apply(two as Suggestion)).toEqual({ status: 200 });
  expect(fileNow('several.txt')).toBe('two\n');
  expect((await listed()).map((s) => s.canApply)).toEqual([false, false]);
});

test('shows a suggestion on the old side without offering it', async () => {
  suggest('src/values.ts', 5, 5, suggestionBlock('export const value5 = 6;'), 'left');
  const shown = await only();
  expect(text(shown.before)).toEqual(['export const value5 = 5;']);
  expect(shown.canApply).toBe(false);
  expect((await apply(shown)).status).toBe(409);
});

test('offers it only to someone who may push to the source branch', async () => {
  suggest('src/values.ts', 9, 9, suggestionBlock('export const value9 = 99;'));
  const denied = async (...what: (number | string)[]) => {
    ado.state.denied = new Set(what);
    forgetPermissions();
    return (await only()).canApply;
  };
  expect(await denied(`4 ${branchToken(PROJECT, REPO, 'main')}`)).toBe(true);
  expect(await denied(`4 ${branchToken(PROJECT, REPO, BRANCH)}`)).toBe(false);
  expect(await apply(await only())).toMatchObject({
    status: 403,
    error: `You are not allowed to push to ${BRANCH}`,
  });

  const policy = { refName: `refs/heads/${BRANCH}`, isEnabled: true, isBlocking: true };
  ado.state.policies = [
    { ...policy, settings: { scope: [{ repositoryId: REPO, refName: policy.refName }] } },
  ];
  expect(await denied(128)).toBe(false);
  expect(await denied()).toBe(true);
  ado.state.policies = [{ ...policy, settings: { scope: [{ repositoryId: REPO }] } }];
  expect(await denied(128)).toBe(true);

  const branch = ado.state.branches.get(`${REPO} refs/heads/${BRANCH}`);
  Object.assign(branch ?? {}, { isLocked: true, isLockedBy: lee });
  expect((await only()).canApply).toBe(false);
  Object.assign(branch ?? {}, { isLocked: false });
  expect(pushes()).toEqual([]);
});

test('pushes to the fork a pull request comes from, with the permissions there', async () => {
  const fork = { id: '55555555-5555-4555-8555-555555555555', project: { id: PROJECT } };
  const pr = ado.state.prs.get(PR);
  const own = ado.state.branches.get(`${REPO} refs/heads/${BRANCH}`);
  if (!pr || !own) throw new Error('missing fixture');
  ado.state.branches.set(`${fork.id} refs/heads/${BRANCH}`, { ...own });
  pr.forkSource = { repository: fork };
  suggest('src/values.ts', 11, 11, suggestionBlock('export const value11 = 111;'));
  ado.state.denied = new Set([`4 ${branchToken(PROJECT, fork.id, BRANCH)}`]);
  expect((await only()).canApply).toBe(false);
  ado.state.denied.clear();
  forgetPermissions();
  expect(await apply(await only())).toEqual({ status: 200 });
  expect(pushes()[0]?.path).toContain(`/repositories/${fork.id}/pushes`);
  pr.forkSource = undefined;
  Object.assign(own, ado.state.branches.get(`${fork.id} refs/heads/${BRANCH}`));
});

test('says so when the change is committed but the thread stays open', async () => {
  ado.commit(BRANCH, [{ path: 'half.txt', body: 'a\n' }]);
  suggest('half.txt', 1, 1, suggestionBlock('A'));
  const shown = await only();
  ado.state.failNext = { path: /^PATCH .*threads/, status: 500, message: 'Try later' };
  expect(await apply(shown)).toEqual({
    status: 502,
    error: 'The change was committed, but its thread is still open: Try later',
  });
  expect(fileNow('half.txt')).toBe('A\n');
});

test('offers nothing on a closed pull request', async () => {
  const pr = ado.state.prs.get(PR);
  suggest('src/values.ts', 13, 13, suggestionBlock('export const value13 = 133;'));
  Object.assign(pr ?? {}, { status: 'abandoned' });
  const shown = await only();
  expect(shown.canApply).toBe(false);
  expect(await apply(shown)).toMatchObject({ status: 409, error: 'This pull request is closed' });
  Object.assign(pr ?? {}, { status: 'active' });
  expect(((await (await send('GET', '')).json()) as PrDetail).status).toBe('active');
});
