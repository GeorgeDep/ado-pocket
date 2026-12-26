import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../server/config';
import type { CodeFile, FileDiff, FoundCode, FoundFiles, Token } from '../shared/types';
import { origin, root } from './env';
import { REPO as KNOWN_REPO } from './fake-ado';
import { workingCopy } from './fixture-repo';
import { harness } from './harness';

const REPO = 'c0de0000-0000-4000-8000-000000000001';
const LIBRARY = 'a'.repeat(40);
const { cookie, request, close } = harness('code');
afterAll(close);

const work = join(root, 'code-work');
const { git, write } = workingCopy(work);
write('src/orders.ts', 'export const total = 1;\nconst x = Total + a.b;\n');
write('src/old.ts', 'export const gone = 1;\n');
write('src/orders/list [all].ts', '\tlist(total);\r\n');
write('--output=stolen', 'aXb --help\n');
write('docs/Écran.md', 'Le café\n');
write('docs/shot.png', new Uint8Array([137, 80, 78, 71, 0, 1]));
write('lib/data.bin', new Uint8Array([116, 111, 116, 97, 108, 0, 1]));
write('lib/app.min.js', `${'a();'.repeat(100_000)}needle();${'b();'.repeat(100_000)}\n`);
write('lib/long.ts', Array.from({ length: 30_000 }, (_, i) => `const many${i + 1} = ${i + 1};\n`).join(''));
write('lib/huge.txt', 'x'.repeat(10_000_001));
write('lib/empty.txt', '');
for (let i = 0; i < 60; i++) write(`pages/page${i}.txt`, 'lots\n'.repeat(12));
git('add', '-A');
git('update-index', '--add', '--cacheinfo', `160000,${LIBRARY},vendor/library`);
git('commit', '-q', '-m', 'Start');
const base = git('rev-parse', 'HEAD');
git('mv', 'src/old.ts', 'src/new.ts');
git('rm', '-q', 'docs/Écran.md');
git('update-index', '--cacheinfo', `160000,${'b'.repeat(40)},vendor/library`);
git('commit', '-q', '-m', 'Move');
const head = git('rev-parse', 'HEAD');
git('clone', '-q', '--bare', work, join(root, REPO));

const get = (what: string, query: Record<string, string>) =>
  request(`/api/repos/${REPO}/${what}?${new URLSearchParams(query)}`, { headers: { cookie, origin } });
async function ok<T>(what: string, query: Record<string, string>): Promise<T> {
  const res = await get(what, query);
  if (res.status !== 200) throw new Error(`${what}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const search = (q: string, at = head) => ok<FoundCode>('search', { commit: at, q });
const places = ({ files }: FoundCode) => files.flatMap((f) => f.lines.map((l) => `${f.path}:${l.n}`));
const find = async (q: string, at = head) => (await ok<FoundFiles>('files', { commit: at, q })).paths;
const open = (path: string, at = head) => ok<CodeFile>('file', { commit: at, path });
const textOf = (tokens: Token[] | undefined) => tokens?.map((t) => t[0]).join('');

test('finds text anywhere in the repository, whatever its case, and marks it', async () => {
  const found = await search('total');
  expect(places(found)).toEqual(['src/orders.ts:1', 'src/orders.ts:2', 'src/orders/list [all].ts:1']);
  expect(found.files[0]?.lines[1]?.s).toEqual([['const x = '], ['Total', null, 1], [' + a.b;']] as never);
  expect(textOf(found.files[1]?.lines[0]?.s)).toBe('list(total);');
  expect(found.more).toBe(false);
  expect(places(await search('CAFÉ', base))).toEqual(['docs/Écran.md:1']);
  expect(await search('nowhere to be found')).toEqual({ files: [], more: false });
});

test('takes what is searched for as plain text', async () => {
  expect(places(await search('a.b'))).toEqual(['src/orders.ts:2']);
  expect(places(await search('--help'))).toEqual(['--output=stolen:1']);
  expect(places(await search('-e'))).toEqual([]);
  expect(places(await search('[all]'))).toEqual([]);
  expect(places(await search('list('))).toEqual(['src/orders/list [all].ts:1']);
  for (const q of ['', '  ', 'total\nlist', 'to\0tal', 'x'.repeat(401)]) {
    expect((await get('search', { commit: head, q })).status).toBe(400);
  }
  for (const what of ['search', 'files', 'file']) {
    const res = await get(what, { commit: '--output=/tmp/x', q: 'total', path: 'src/orders.ts' });
    expect(res.status).toBe(400);
  }
});

test('stops at a limit, and shows the part of a long line that matches', async () => {
  const many = await search('const many');
  expect(many.files.map((f) => [f.path, f.lines.length, f.more])).toEqual([['lib/long.ts', 50, true]]);
  expect(many.more).toBe(true);
  const lots = await search('lots');
  expect(places(lots)).toHaveLength(500);
  expect(lots.more).toBe(true);
  expect(lots.files.every((f) => f.lines.length > 0)).toBe(true);
  const [minified] = (await search('needle')).files;
  expect(minified?.path).toBe('lib/app.min.js');
  const shown = textOf(minified?.lines[0]?.s) ?? '';
  expect(shown).toContain('needle();');
  expect(shown.length).toBeLessThan(260);
});

test('stops a search when whoever asked has left', async () => {
  const bin = join(root, 'slow-git');
  const started = join(bin, 'started');
  await Bun.write(
    join(bin, 'git'),
    `#!/bin/sh\ncase " $* " in *" grep "*) echo $$ > '${started}'; exec sleep 60;; esac\nexec '${Bun.which('git')}' "$@"\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  const usual = process.env.PATH;
  process.env.PATH = `${bin}:${usual}`;
  const server = Bun.serve({
    port: 0,
    fetch: ({ url, headers, signal }) => request(url, { headers, signal }),
  });
  try {
    const left = new AbortController();
    const answer = fetch(new URL(`/api/repos/${REPO}/search?commit=${head}&q=total`, server.url), {
      headers: { cookie },
      signal: left.signal,
    });
    while (!existsSync(started)) await Bun.sleep(10);
    const pid = Number(await Bun.file(started).text());
    const running = () => Bun.spawnSync(['kill', '-0', `${pid}`]).exitCode === 0;
    expect(running()).toBe(true);
    left.abort();
    expect(answer).rejects.toThrow();
    while (running()) await Bun.sleep(10);
  } finally {
    process.env.PATH = usual;
    server.stop(true);
  }
});

test('finds files by part of their path, the closest name first', async () => {
  expect(await find('ORDERS')).toEqual(['src/orders.ts', 'src/orders/list [all].ts']);
  expect(await find('src list')).toEqual(['src/orders/list [all].ts']);
  expect(await find('[all]')).toEqual(['src/orders/list [all].ts']);
  expect(await find('*')).toEqual([]);
  expect(await find('')).toEqual([]);
  expect(await find('écran', base)).toEqual(['docs/Écran.md']);
  expect(await find('écran')).toEqual([]);
  expect(await find('library')).toEqual([]);
  expect((await ok<FoundFiles>('files', { commit: head, q: 'page' })).more).toBe(true);
});

test('describes any file of a version, and only files', async () => {
  expect(await open('src/orders.ts')).toMatchObject({ kind: 'text', total: 2, longest: 23 });
  expect(await open('src/orders/list [all].ts')).toMatchObject({ kind: 'text', total: 1 });
  expect(await open('--output=stolen')).toMatchObject({ kind: 'text', total: 1 });
  expect(await open('lib/long.ts')).toMatchObject({ kind: 'text', total: 30_000 });
  expect(await open('lib/app.min.js')).toMatchObject({ kind: 'text', total: 1, longest: 2000 });
  expect(await open('lib/empty.txt')).toMatchObject({ kind: 'text', total: 0 });
  expect(await open('docs/shot.png')).toMatchObject({ kind: 'image' });
  expect(await open('lib/data.bin')).toMatchObject({ kind: 'binary' });
  expect(await open('lib/huge.txt')).toMatchObject({ kind: 'large' });
  expect(await open('vendor/library', base)).toEqual({ kind: 'submodule', sha: LIBRARY });
  for (const path of [
    'src',
    'src/',
    'src/*.ts',
    ':/src/orders.ts',
    'missing.ts',
    'docs/Écran.md',
    'src/old.ts',
  ])
    expect((await get('file', { commit: head, path })).status).toBe(404);
  expect(await open('docs/Écran.md', base)).toMatchObject({ kind: 'text' });
  expect(await open('src/old.ts', base)).toMatchObject({ kind: 'text' });
  for (const path of ['', 'src\0']) expect((await get('file', { commit: head, path })).status).toBe(400);
});

test('reads the end of a long file in colour, and cuts lines that are too long to show', async () => {
  const lines = async (path: string, from: number, to: number, more = {}) => {
    const file = await open(path);
    return ok<Token[][]>('lines', { path, sha: file.sha, from: `${from}`, to: `${to}`, ...more });
  };
  const end = await lines('lib/long.ts', 29_999, 30_200);
  expect(end.map(textOf)).toEqual(['const many29999 = 29999;', 'const many30000 = 30000;']);
  expect(end[1]?.[0]).toEqual(['const', 'k']);
  expect(textOf((await lines('lib/app.min.js', 1, 1, { cut: 'long' }))[0])).toHaveLength(2001);
  expect(textOf((await lines('lib/app.min.js', 1, 1))[0])?.length).toBeGreaterThan(800_000);
});

test('shows which commit a submodule moved to', async () => {
  const diff = await ok<FileDiff>('diff', {
    base,
    head,
    path: 'vendor/library',
    oldSha: LIBRARY,
    newSha: 'b'.repeat(40),
  });
  expect(diff.kind).toBe('text');
});

test('refuses a repository id that is not one, on every route', async () => {
  git('clone', '-q', '--bare', work, join(config.dataDir, 'outside.git'));
  const path = 'src/orders.ts';
  const { sha } = await open(path);
  const { sha: picture } = await open('docs/shot.png');
  const routes: [string, Record<string, string>][] = [
    [`blob/${picture}`, { name: 'shot.png' }],
    ['diff', { base, head, path, oldSha: sha, newSha: sha }],
    ['lines', { path, sha, from: '1', to: '2' }],
    ['file', { commit: head, path }],
    ['files', { commit: head, q: 'orders' }],
    ['search', { commit: head, q: 'total' }],
    ['branches', {}],
    ['tags', {}],
  ];
  const ask = (id: string, what: string, query: Record<string, string>) =>
    request(`/api/repos/${id}/${what}?${new URLSearchParams(query)}`, { headers: { cookie, origin } });
  for (const [what, query] of routes) {
    for (const id of [
      '..%2Foutside',
      '%2e%2e%2Foutside',
      `${REPO}%2F..%2F..%2Foutside`,
      `${REPO}%0A`,
      'outside',
    ]) {
      const res = await ask(id, what, query);
      expect([id, what, res.status, await res.text()]).toEqual([
        id,
        what,
        400,
        '{"error":"That is not a repository"}',
      ]);
    }
    expect([what, (await ask(KNOWN_REPO, what, query)).status]).not.toEqual([what, 400]);
  }
});
