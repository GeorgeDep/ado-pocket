import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test';
import * as raw from '../server/pipelines/ado';
import { isProduction } from '../server/pipelines/map';
import type { Following, RunDetail, ServerEvent } from '../shared/types';
import { ado, origin } from './env';
import { ana, me } from './fake-ado';
import { API_PIPELINE, APP_PIPELINE, PROD } from './fake-pipelines';
import { harness } from './harness';

const { pipelines, state } = ado;
let app = harness('following');
const builds = new Map(pipelines.builds);
const deployments = [...(pipelines.deployments.get(PROD) ?? [])];
const merged = structuredClone(state.prs);

function restore() {
  pipelines.builds.clear();
  for (const [id, held] of builds) pipelines.builds.set(id, held);
  pipelines.deployments.set(PROD, [...deployments]);
  state.prs.clear();
  for (const [id, pr] of merged) state.prs.set(id, structuredClone(pr));
}
afterAll(() => {
  app.close();
  restore();
});
beforeEach(async () => {
  restore();
  for (const kind of ['run', 'pr'] as const)
    for (const id of app.store.followed(kind)) app.runs.unfollow(kind, id);
  await app.runs.refresh();
  app.alerts.length = 0;
});

const send = (method: string, path: string) =>
  app.request(`/api${path}`, { method, headers: { cookie: app.cookie, origin } });
const read = async <T>(path: string) => (await send('GET', path)).json() as Promise<T>;
const follow = async (path: string) => {
  const res = await send('PUT', `${path}/follow`);
  return res.status === 200 ? 'ok' : ((await res.json()) as { error: string }).error;
};
const told = () => app.alerts.map((a) => [a.title, a.path]);

function start(id: number, by = ana, minutesAgo = 1) {
  return pipelines.addBuild(
    { id, pipeline: APP_PIPELINE, minutesAgo, status: 'inProgress', subject: `Run ${id}`, requestedFor: by },
    [{ name: 'Build', running: true }],
  );
}
function release(id: number, sourceVersion: string, stage: { running?: boolean } = {}) {
  const held = pipelines.addBuild(
    {
      id,
      pipeline: API_PIPELINE,
      minutesAgo: 1,
      status: 'inProgress',
      sourceVersion,
      subject: `Release ${id}`,
    },
    [
      stage.running ? { name: 'Deploy to prod', running: true } : pipelines.passed('Deploy to prod'),
      { name: 'After', running: true },
    ],
  );
  pipelines.deploy(PROD, id, 'Deploy to prod', 'succeeded');
  const [record] = pipelines.deployments.get(PROD) ?? [];
  if (record) record.finishTime = new Date().toISOString();
  return held;
}
const { test: api88, dev: api89 } = ado.api;

test('tells once when a followed run finishes, however it ends, and follows it no longer', async () => {
  for (const [id, result, title] of [
    [9201, 'succeeded', 'app succeeded'],
    [9202, 'partiallySucceeded', 'app succeeded with issues'],
    [9203, 'failed', 'app failed'],
    [9204, 'canceled', 'app was canceled'],
  ] as const) {
    app.alerts.length = 0;
    const held = start(id);
    expect(await follow(`/runs/${id}`)).toBe('ok');
    expect((await read<RunDetail>(`/runs/${id}`)).following).toBe(true);
    await app.runs.refresh();
    expect(told()).toEqual([]);
    pipelines.finish(held, result);
    await app.runs.refresh();
    await app.runs.refresh();
    expect(told()).toEqual([[title, `/runs/${id}`]]);
    expect((await read<RunDetail>(`/runs/${id}`)).following).toBe(false);
  }
});

test('gives one notification for a followed run of mine that fails', async () => {
  const held = start(9210, me);
  await follow('/runs/9210');
  await app.runs.refresh();
  pipelines.finish(held, 'failed');
  await app.runs.refresh();
  await app.runs.refresh();
  expect(app.alerts).toEqual([
    { about: 'run-9210', title: 'app failed', body: 'Build\nRun 9210', path: '/runs/9210' },
  ]);
});

test('tells about a run that finished while the server was stopped, and not again after a restart', async () => {
  const held = start(9220, ana, 60 * 24 * 90);
  await follow('/runs/9220');
  await app.runs.refresh();
  app.close();
  pipelines.finish(held, 'succeeded');
  app = harness('following');
  await app.runs.refresh();
  expect(told()).toEqual([['app succeeded', '/runs/9220']]);
  app.close();
  app = harness('following');
  await app.runs.refresh();
  expect(told()).toEqual([]);
});

test('follows no run by itself, none that is over, and stops when asked or when the run is gone', async () => {
  const held = start(9230);
  await app.runs.refresh();
  await follow('/runs/9230');
  expect((await send('DELETE', '/runs/9230/follow')).status).toBe(200);
  expect((await read<RunDetail>('/runs/9230')).following).toBe(false);
  pipelines.finish(held, 'succeeded');
  await app.runs.refresh();
  expect(told()).toEqual([]);
  expect(await follow('/runs/9230')).toBe('This run has already finished');
  expect((await read<RunDetail>('/runs/9230')).following).toBe(false);

  start(9231);
  await follow('/runs/9231');
  pipelines.builds.delete(9231);
  await app.runs.refresh();
  expect(app.store.followed('run').size).toBe(0);
  expect(told()).toEqual([]);
});

test('tells when a pull request reaches production, in whichever run brings it', async () => {
  expect(await read<Following>('/prs/89/follow')).toMatchObject({ canFollow: true, following: false });
  expect(await follow('/prs/88')).toBe('ok');
  expect(await follow('/prs/89')).toBe('ok');
  expect((await read<Following>('/prs/89/follow')).following).toBe(true);
  release(9240, ado.api.prod);
  await app.runs.refresh();
  expect(told()).toEqual([]);
  release(9241, api88);
  await app.runs.refresh();
  expect(app.alerts).toEqual([
    {
      about: 'pr-88',
      title: 'Deployed to production',
      body: 'Load the orders in one pass\napi main',
      path: '/runs/9241',
    },
  ]);
  release(9242, api89);
  await app.runs.refresh();
  await app.runs.refresh();
  expect(told().slice(1)).toEqual([['Deployed to production', '/runs/9242']]);
  expect((await read<Following>('/prs/89/follow')).following).toBe(false);
  expect(await follow('/prs/88')).toBe('This pull request is already in production');
  expect(await read<Following>('/prs/88/follow')).toEqual({ following: false, canFollow: false });
});

test('waits for the whole production stage, and for a deployment that worked', async () => {
  await follow('/prs/88');
  const failed = release(9250, api88);
  const [record] = pipelines.deployments.get(PROD) ?? [];
  if (record) record.result = 'failed';
  pipelines.finish(failed, 'failed');
  await app.runs.refresh();
  expect(told()).toEqual([]);
  const held = release(9251, api88, { running: true });
  await app.runs.refresh();
  expect(told()).toEqual([]);
  pipelines.finish(held, 'succeeded');
  await app.runs.refresh();
  expect(told()).toEqual([['Deployed to production', '/runs/9251']]);
});

test('follows an open pull request through its merge, and drops an abandoned one', async () => {
  const pr = state.prs.get(88);
  if (!pr) throw new Error('no pull request 88');
  const { closedDate } = pr;
  Object.assign(pr, { status: 'active', closedDate: undefined });
  expect(await follow('/prs/88')).toBe('ok');
  release(9260, api88);
  await app.runs.refresh();
  expect(told()).toEqual([]);
  Object.assign(pr, { status: 'completed', closedDate });
  await app.runs.refresh();
  expect(told()).toEqual([['Deployed to production', '/runs/9260']]);

  expect(await follow('/prs/102')).toBe('ok');
  const other = state.prs.get(102);
  if (other) other.status = 'abandoned';
  const seen: ServerEvent[] = [];
  app.events.subscribe((e) => seen.push(e));
  await app.runs.refresh();
  expect(seen).toContainEqual({ type: 'pr', id: 102 });
  expect(await read<Following>('/prs/102/follow')).toMatchObject({ canFollow: false, following: false });
  expect(await follow('/prs/102')).toBe('This pull request is abandoned');
});

test('offers nothing to follow a pull request to without a production environment', async () => {
  const [production] = pipelines.environments.splice(0, 1);
  raw.environments.forget();
  expect((await read<Following>('/prs/88/follow')).canFollow).toBe(false);
  expect(await follow('/prs/88')).toBe('This project has no production environment');
  if (production) pipelines.environments.unshift(production);
  raw.environments.forget();
});

test('keeps following when Azure DevOps does not answer', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  await follow('/prs/88');
  release(9270, api88);
  state.failNext = { path: /GET .*\/pullrequests\/88$/, status: 500, message: 'Busy' };
  await app.runs.refresh();
  expect(told()).toEqual([]);
  await app.runs.refresh();
  expect(told()).toEqual([['Deployed to production', '/runs/9270']]);
  errors.mockRestore();
});

test('looks past a deployment whose commit is gone', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  await follow('/prs/88');
  release(9280, 'd'.repeat(40));
  release(9281, api88);
  await app.runs.refresh();
  expect(told()).toEqual([['Deployed to production', '/runs/9281']]);
  errors.mockRestore();
});

test('knows production by its name, and not what comes before it', () => {
  const names = [
    'prod',
    'shop-prod',
    'Production',
    'eu production',
    'preprod',
    'pre-prod',
    'non-production',
    'test',
  ];
  expect(names.filter(isProduction)).toEqual(['prod', 'shop-prod', 'Production', 'eu production']);
});
