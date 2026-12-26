import type { CodeFile, FoundCode, FoundFiles, FoundIn, Token } from '../shared/types';
import { AdoError } from './ado/client';
import { fileFacts } from './diff';
import { ensureCommits, git, gitDir, startGit } from './git';

const MOST_FILES = 50;
const MOST_LINES = 500;
const MOST_LINES_IN_FILE = 50;
const SEARCH_WITHIN_MS = 20_000;
const LEAD = 12;
const SHOWN = 240;
const TREES = 4;

const trees = new Map<string, Promise<string[]>>();

type Entry = { type: string; sha: string; size: number; path: string };

function parseTree(said: string): Entry[] {
  return said.split('\0').flatMap((entry) => {
    const [, type, sha, size, path] = /^\d+ (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(entry) ?? [];
    return type && sha && path ? [{ type, sha, size: Number(size) || 0, path }] : [];
  });
}

const listTree = async (repoId: string, args: string[]) =>
  parseTree(await git(['-C', gitDir(repoId), '--literal-pathspecs', 'ls-tree', '-z', '-l', ...args]));

function pathsAt(repoId: string, commit: string): Promise<string[]> {
  const key = `${repoId}:${commit}`;
  const job =
    trees.get(key) ??
    ensureCommits(repoId, [commit])
      .then(() => listTree(repoId, ['-r', commit]))
      .then((entries) => entries.filter((e) => e.type === 'blob').map((e) => e.path));
  trees.delete(key);
  trees.set(key, job);
  job.catch(() => trees.delete(key));
  if (trees.size > TREES) trees.delete(trees.keys().next().value as string);
  return job;
}

export function rankPaths(paths: string[], typed: string): string[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const last = words.at(-1);
  if (last === undefined) return [];
  return paths
    .flatMap((path) => {
      const low = path.toLowerCase();
      if (!words.every((w) => low.includes(w))) return [];
      const at = low.slice(low.lastIndexOf('/') + 1).indexOf(last);
      return [{ path, rank: at === 0 ? 0 : at > 0 ? 1 : 2 }];
    })
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path, 'en'))
    .map((f) => f.path);
}

export async function findFiles(repoId: string, commit: string, typed: string): Promise<FoundFiles> {
  const found = rankPaths(await pathsAt(repoId, commit), typed);
  return { paths: found.slice(0, MOST_FILES), more: found.length > MOST_FILES };
}

export async function codeFile(repoId: string, commit: string, path: string): Promise<CodeFile> {
  await ensureCommits(repoId, [commit]);
  const entry = (await listTree(repoId, ['--full-tree', commit, '--', path])).find((e) => e.path === path);
  if (entry?.type === 'commit') return { kind: 'submodule', sha: entry.sha };
  if (entry?.type !== 'blob') throw new AdoError('This file is not in this version', 404);
  return fileFacts(repoId, { path, sha: entry.sha, size: entry.size });
}

type Match = { path: string; n: number; text: string };

/** Reads `COMMIT:PATH NUL NUMBER NUL TEXT NEWLINE`; a path can hold newlines, a text cannot. */
async function* readMatches(out: ReadableStream<Uint8Array>): AsyncGenerator<Match> {
  let rest = Buffer.alloc(0);
  for await (const chunk of out) {
    rest = Buffer.concat([rest, chunk]);
    let at = 0;
    for (;;) {
      const name = rest.indexOf(0, at);
      const number = name < 0 ? -1 : rest.indexOf(0, name + 1);
      const end = number < 0 ? -1 : rest.indexOf(10, number + 1);
      if (end < 0) break;
      const path = rest.toString('utf8', at, name);
      yield {
        path: path.slice(path.indexOf(':') + 1),
        n: Number(rest.toString('latin1', name + 1, number)),
        text: rest.toString('utf8', number + 1, end).replace(/\r$/, ''),
      };
      at = end + 1;
    }
    rest = rest.subarray(at);
  }
}

export function around(text: string, wanted: RegExp): Token[] {
  const match = wanted.exec(text);
  const from = match?.index ?? 0;
  const to = from + (match?.[0].length ?? 0);
  const indent = Math.min(text.search(/\S|$/), from);
  const start = from - indent > LEAD * 2 ? from - LEAD : indent;
  const end = Math.max(to, start + SHOWN);
  const tokens: Token[] = [
    [`${start > indent ? '…' : ''}${text.slice(start, from)}`],
    [text.slice(from, to), undefined, 1],
    [`${text.slice(to, end)}${end < text.length ? '…' : ''}`],
  ];
  return tokens.flatMap(([t, ...rest]): Token[] => (t ? [[t.toWellFormed(), ...rest]] : []));
}

export async function searchCode(
  repoId: string,
  commit: string,
  text: string,
  gone: AbortSignal,
): Promise<FoundCode> {
  await ensureCommits(repoId, [commit]);
  if (gone.aborted) return { files: [], more: true };
  const late = AbortSignal.timeout(SEARCH_WITHIN_MS);
  const args = ['-I', '-n', '-z', '-F', '-i', '--full-name', '--no-color', '--no-column', '-e', text];
  const proc = startGit(
    ['-C', gitDir(repoId), 'grep', ...args, commit, '--'],
    { ...process.env, LC_ALL: 'C.UTF-8' },
    AbortSignal.any([gone, late]),
  );
  const wanted = new RegExp(text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'iu');
  const files: FoundIn[] = [];
  let count = 0;
  for await (const { path, n, text: line } of readMatches(proc.stdout)) {
    let file = files.at(-1);
    if (file?.path !== path) {
      file = { path, lines: [], more: false };
      files.push(file);
    }
    if (file.lines.length === MOST_LINES_IN_FILE) {
      file.more = true;
      continue;
    }
    if (count === MOST_LINES) {
      if (file.lines.length === 0) files.pop();
      proc.kill();
      return { files, more: true };
    }
    file.lines.push({ n, s: around(line, wanted) });
    count++;
  }
  const code = await proc.exited;
  if (gone.aborted || late.aborted) return { files, more: true };
  if (code > 1) throw new AdoError('The search failed', 502);
  return { files, more: files.some((f) => f.more) };
}
