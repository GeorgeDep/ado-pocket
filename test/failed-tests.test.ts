import { afterAll, expect, test } from 'bun:test';
import type { FailedTests, RunDetail, Session, TestFailure } from '../shared/types';
import { ado } from './env';
import { APP_PIPELINE, orderTests } from './fake-pipelines';
import { harness } from './harness';

const { cookie, request, close } = harness('failed-tests-data');
const { pipelines } = ado;
afterAll(() => {
  for (const id of pipelines.builds.keys()) if (id >= 9200 && id < 9300) pipelines.builds.delete(id);
  close();
});

const send = async (path: string) => request(`/api${path}`, { headers: { cookie } });
async function ok<T>(path: string): Promise<T> {
  const res = await send(path);
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const failed = (run: number) => ok<FailedTests>(`/runs/${run}/tests`);
const names = async (run: number) => (await failed(run)).tests.map((t) => t.name);

const build = (id: number, stages: Parameters<typeof pipelines.addBuild>[1], active = false) =>
  pipelines.addBuild(
    { id, pipeline: APP_PIPELINE, minutesAgo: 5, ...(active ? { status: 'inProgress' } : {}) },
    stages,
  );
const stage = (name: string, running = false) =>
  running ? { name, running, jobs: [] } : { name, result: 'failed' as const, jobs: [] };

build(9200, [stage('Build')]);
pipelines.addTests(9200, orderTests);

test('lists the failed tests of a run with their messages', async () => {
  const { tests, total } = await failed(9200);
  expect(total).toBe(3);
  expect(tests.map((t) => [t.name, t.suite, t.message.split('\n')[0]])).toEqual([
    ['test_total', 'tests.test_orders', 'AssertionError: Expected 12 rows but found 11 <b>in orders</b>'],
    ['shows the total of an order', 'checkout.spec.ts', 'Error: expect(locator).toHaveText(expected)'],
    ['test_refund_is_sent_once', 'tests.test_refunds', 'Timed out after 30 seconds'],
  ]);
});

test('has nothing to list without results or without failures', async () => {
  expect(await failed(9001)).toEqual({ tests: [], total: 0 });
  build(9201, [pipelines.passed('Build')]);
  pipelines.addTests(9201, [
    { name: 'passes', outcome: 'Passed' },
    { name: 'is skipped', outcome: 'NotExecuted' },
    {
      name: 'passes when tried again',
      outcome: 'Passed',
      resultGroupType: 'rerun',
      subResults: [
        { id: 1, outcome: 'Failed', errorMessage: 'Not yet' },
        { id: 2, outcome: 'Passed' },
      ],
    },
  ]);
  expect(await failed(9201)).toEqual({ tests: [], total: 0 });
});

test('opens a failed test with its whole message, stack trace and pictures', async () => {
  const { tests } = await failed(9200);
  const open = (name: string) => {
    const found = tests.find((t) => t.name === name);
    return ok<TestFailure>(`/tests/${found?.run}/${found?.id}`);
  };
  const shown = await open('shows the total of an order');
  expect(shown).toMatchObject({ suite: 'checkout.spec.ts', stack: '    at checkout.spec.ts:48:41' });
  expect(shown.message).toEndWith('Received: "€ 0.00"');
  expect(shown.pictures.map((p) => p.name)).toEqual(['expected.svg', 'actual.svg']);
  const again = await open('test_refund_is_sent_once');
  expect(again.message).toBe('Timed out after 30 seconds');
  expect(again.stack).toContain('test_orders.py');
});

test('serves only pictures, and only by their numbers', async () => {
  const run = (await failed(9200)).tests[0]?.run;
  const at = `/tests/${run}/100001/pictures`;
  const picture = await send(`${at}/1?name=expected.svg`);
  expect(picture.headers.get('content-type')).toBe('image/svg+xml');
  expect(picture.headers.get('content-security-policy')).toContain('sandbox');
  expect(await picture.text()).toContain('<svg');
  for (const refused of ['1?name=page.html', '1', '..%2F..%2F1?name=a.png', '1%3Fx?name=a.png'])
    expect((await send(`${at}/${refused}`)).status).toBe(400);
  expect((await send(`${at}/9?name=a.png`)).status).toBe(404);
  const address = `${ado.url}/Web%20Shop/_apis/test/Runs/${run}/Results/100001/attachments/1`;
  expect((await send(`/attachment?url=${encodeURIComponent(address)}`)).status).toBe(400);
});

test('cuts long messages and lists, and still counts them all', async () => {
  const nightly = await failed(9003);
  expect(nightly.tests).toHaveLength(312);
  expect(Math.max(...nightly.tests.map((t) => t.message.length))).toBe(600);
  const [first] = nightly.tests;
  expect((await ok<TestFailure>(`/tests/${first?.run}/${first?.id}`)).message.length).toBeGreaterThan(15_000);
  build(9202, [stage('Build')]);
  for (const job of ['One', 'Two'])
    pipelines.addTests(
      9202,
      Array.from({ length: 1100 }, (_, i) => ({ name: `${job} ${i}`, errorMessage: 'No' })),
      { job },
    );
  const many = await failed(9202);
  expect([many.tests.length, many.total]).toEqual([500, 2200]);
});

test('says which stage a test failed in when several have failures', async () => {
  build(9203, [stage('Check dev'), stage('Check test')]);
  for (const at of ['Checkdev', 'Checktest'])
    pipelines.addTests(9203, [{ name: 'opens', suite: 'smoke', errorMessage: 'No' }], { stage: at });
  expect((await failed(9203)).tests.map((t) => t.suite)).toEqual(['Check dev, smoke', 'Check test, smoke']);
});

test('shows only the latest attempt of each job of a stage', async () => {
  const { records } = build(9204, [stage('Build', true)], true);
  const fail = (name: string, job: string, attempt: number) =>
    pipelines.addTests(9204, [{ name, errorMessage: 'No' }], { job, attempt });
  fail('old unit', 'Unit', 1);
  fail('old lint', 'Lint', 1);
  expect(await names(9204)).toEqual(['old unit', 'old lint']);
  const own = records.find((r) => r.type === 'Stage');
  if (own) own.attempt = 2;
  expect(await names(9204)).toEqual([]);
  fail('new unit', 'Unit', 2);
  expect(await names(9204)).toEqual(['new unit']);
  if (own) Object.assign(own, { state: 'completed', result: 'failed' });
  expect(await names(9204)).toEqual(['new unit', 'old lint']);
});

test('picks up results that arrive while the run goes on', async () => {
  build(9205, [stage('Build', true)], true);
  expect(await names(9205)).toEqual([]);
  const { run, results } = pipelines.addTests(9205, [{ name: 'first', errorMessage: 'No' }], {
    state: 'InProgress',
  });
  expect(await names(9205)).toEqual(['first']);
  results.push({ id: 100_001, outcome: 'Failed', testCaseTitle: 'second', errorMessage: 'No' });
  Object.assign(run, { state: 'Completed', totalTests: 2, lastUpdatedDate: '2026-12-26T10:00:00Z' });
  expect(await names(9205)).toEqual(['first', 'second']);
});

test('a refused or failing request for tests leaves the run and the sign-in alone', async () => {
  ado.state.refused = /_apis\/test\//;
  expect((await send('/runs/9200/tests')).status).toBe(403);
  expect((await ok<Session>('/session')).azure).toBe('ok');
  expect((await ok<RunDetail>('/runs/9200')).stages[0]?.state).toBe('failed');
  ado.state.refused = null;
  ado.state.failNext = { path: /test\/runs$/, status: 500, message: 'Try later' };
  expect((await send('/runs/9200/tests')).status).toBe(500);
  expect((await failed(9200)).total).toBe(3);
});
