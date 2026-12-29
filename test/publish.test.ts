import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test';
import { forgetPermissions } from '../server/ado/permissions';
import type { RawPr } from '../server/ado/raw';
import type { FoundPrs, ListedPr, PrDetail, Ticket } from '../shared/types';
import { ado, origin } from './env';
import { harness } from './harness';

const EDIT_PRS = 16384;
const { watcher, cookie, request, close } = harness('publish-data');

afterAll(close);
beforeEach(() => {
  ado.state.lists.length = 0;
});

const send = (method: string, path: string, body?: unknown) =>
  request(`/api${path}`, {
    method,
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
async function read<T>(path: string): Promise<T> {
  const res = await send('GET', path);
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const publish = () => send('PATCH', '/prs/103', { isDraft: false });

const drafts = async () => ({
  list: await listedAs(103),
  found: (await read<FoundPrs>('/prs/search?q=somebody')).prs.find((p) => p.id === 103),
  ticket: (await read<Ticket>('/tickets/4318')).prs.find((p) => p.id === 103),
});
const listedAs = async (id: number) => (await read<{ prs: ListedPr[] }>('/prs')).prs.find((p) => p.id === id);
async function withDraft(run: (raw: RawPr) => Promise<void>) {
  const raw = ado.state.prs.get(103) as RawPr;
  const before = structuredClone(raw);
  raw.isDraft = true;
  ado.state.workItems.set(103, [4318]);
  forgetPermissions();
  try {
    await watcher.refresh();
    await run(raw);
  } finally {
    ado.state.denied = new Set();
    forgetPermissions();
    ado.state.prs.set(103, before);
    ado.state.workItems.set(103, []);
    await watcher.refresh();
  }
}

test('says which drafts this person may publish, wherever they are listed', async () => {
  expect(await listedAs(103)).toMatchObject({ isDraft: false, canPublish: false });
  await withDraft(async () => {
    const may = { isDraft: true, canPublish: true };
    expect(await drafts()).toMatchObject({ list: may, found: may, ticket: may });
    expect(await listedAs(101)).toMatchObject({ canPublish: false });

    ado.state.denied = new Set([EDIT_PRS]);
    forgetPermissions();
    await watcher.refresh();
    const mayNot = { isDraft: true, canPublish: false };
    expect(await drafts()).toMatchObject({ list: mayNot, found: mayNot, ticket: mayNot });
    expect((await read<PrDetail>('/prs/103')).canEdit).toBe(false);
  });
});

test('asks once who may publish, however many drafts there are, and lists them when that is refused', async () => {
  const asked = spyOn(globalThis, 'fetch');
  const questions = () =>
    asked.mock.calls.filter(([url]) => `${url}`.includes('permissionevaluation')).length;
  const raws = [101, 102, 104].map((id) => ado.state.prs.get(id) as RawPr);
  const before = raws.map((raw) => raw.isDraft);
  for (const raw of raws) raw.isDraft = true;
  try {
    await withDraft(async () => {
      expect(questions()).toBe(1);
      await read('/prs');
      await read('/prs/search?q=main');
      await watcher.refresh();
      expect(questions()).toBe(1);

      ado.state.refused = /permissionevaluationbatch/;
      forgetPermissions();
      await watcher.refresh();
      expect(await listedAs(103)).toMatchObject({ isDraft: true, canPublish: false });
      expect(await read<{ azure: string }>('/session')).toMatchObject({ azure: 'ok' });
      ado.state.refused = null;
    });
  } finally {
    ado.state.refused = null;
    raws.forEach((raw, i) => {
      raw.isDraft = before[i] === true;
    });
    asked.mockRestore();
    await watcher.refresh();
  }
});

test('lists a draft as published as soon as it is, also when an older list comes later', async () => {
  await withDraft(async () => {
    const older = watcher.refresh();
    while (ado.state.lists.length === 0) await Bun.sleep(1);
    expect((await publish()).status).toBe(200);
    const published = { isDraft: false, canPublish: false };
    expect(await drafts()).toMatchObject({ list: published, found: published, ticket: published });
    await older;
    expect(await drafts()).toMatchObject({ list: published, found: published, ticket: published });
    expect((await publish()).status).toBe(200);
    expect(await listedAs(103)).toMatchObject(published);
  });
});

test('says why a draft was not published, and lists what became of it', async () => {
  await withDraft(async (raw) => {
    ado.state.failNext = { path: /^PATCH .*pullRequests\/103$/, status: 403, message: 'TF1: Not for you' };
    const refused = await publish();
    expect([refused.status, await refused.json()]).toEqual([403, { error: 'Not for you' }]);
    expect(await listedAs(103)).toMatchObject({ isDraft: true, canPublish: true });

    raw.status = 'completed';
    const late = await publish();
    expect([late.status, await late.json()]).toEqual([
      400,
      { error: 'The pull request cannot be edited due to its state.' },
    ]);
    for (let i = 0; i < 100 && (await listedAs(103)); i++) await Bun.sleep(10);
    expect(await listedAs(103)).toBeUndefined();
  });
});
