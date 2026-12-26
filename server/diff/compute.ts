import type { CodeFile, FileDiff, Suggestion, Token } from '../../shared/types';
import { highlight } from './highlight';
import { buildHunks, type PlainHunk, type PlainLine, parsePatch } from './parse';

export type DiffRequest = {
  dir: string;
  path: string;
  oldPath: string;
  oldSha: string | null;
  newSha: string | null;
  base: string;
  head: string;
  ignoreSpace: boolean;
};
export type LinesRequest = { dir: string; path: string; sha: string; from: number; to: number; cut: boolean };
export type FileRequest = { dir: string; path: string; sha: string; size: number };
export type SuggestionRequest = { path: string; above: string[]; before: string[]; after: string[] };

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;
const CACHE_SIZE = 60;
const WHOLE_FILE_LINES = 5000;
const LEAD_IN = 200;
const LARGEST_FILE = 10_000_000;
const LONGEST_LINE = 2000;
const BINARY_WITHIN = 8000;

type Range = { from: number; to: number };
type Source = { lines: string[]; binary: boolean; tokens: Promise<Token[][]> | null };
const sources = new Map<string, Promise<Source>>();

async function run(args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(err.trim());
  return out;
}

function source(dir: string, sha: string, path: string): Promise<Source> {
  const key = `${sha}:${path.split('.').at(-1)}`;
  const hit = sources.get(key);
  if (hit) {
    sources.delete(key);
    sources.set(key, hit);
    return hit;
  }
  const job = run(['-C', dir, 'cat-file', 'blob', sha]).then((text): Source => {
    const lines = text.replaceAll('\r\n', '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    const binary = text.slice(0, BINARY_WITHIN).includes('\0');
    const whole = !binary && lines.length <= WHOLE_FILE_LINES;
    return { lines, binary, tokens: whole ? highlight(lines.join('\n'), path) : null };
  });
  job.catch(() => sources.delete(key));
  sources.set(key, job);
  if (sources.size > CACHE_SIZE) sources.delete(sources.keys().next().value as string);
  return job;
}

async function tokensIn({ lines, tokens }: Source, path: string, ranges: Range[]): Promise<Token[][]> {
  if (tokens) return tokens;
  const sparse: Token[][] = [];
  let done = 0;
  for (const { from, to } of ranges) {
    const start = Math.max(1, done + 1, from - LEAD_IN);
    const end = Math.min(lines.length, to);
    if (end < start) continue;
    const slice = await highlight(lines.slice(start - 1, end).join('\n'), path);
    slice.forEach((line, i) => {
      sparse[start - 1 + i] = line;
    });
    done = end;
  }
  return sparse;
}

const width = (line: string) => line.replaceAll('\t', '    ').length;

const rangesOf = (hunks: PlainHunk[], side: 'o' | 'n'): Range[] =>
  hunks.flatMap((h) => {
    const numbers = h.lines.flatMap((l) => l[side] ?? []);
    const from = numbers[0];
    const to = numbers.at(-1);
    return from !== undefined && to !== undefined ? [{ from, to }] : [];
  });

export async function computeDiff(r: DiffRequest): Promise<FileDiff> {
  if (IMAGE.test(r.path)) return { kind: 'image', old: r.oldSha, new: r.newSha };
  const paths = r.oldPath === r.path ? [r.path] : [r.oldPath, r.path];
  const flags = ['--no-color', '--no-ext-diff', '--diff-algorithm=histogram', '-M', '-U3'];
  if (r.ignoreSpace) flags.push('-w');
  const patch = await run([
    '-C',
    r.dir,
    '--literal-pathspecs',
    'diff',
    ...flags,
    r.base,
    r.head,
    '--',
    ...paths,
  ]);
  const header = patch.split('\n@@')[0] ?? '';
  if (/^Binary files .* differ$/m.test(header)) return { kind: 'binary' };
  const hunks = parsePatch(patch);
  if (hunks.length === 0) return { kind: 'unchanged' };
  const submodule = /^(index \S+|new file mode|deleted file mode) 160000$/m.test(header);
  const [old, now] = await Promise.all([
    r.oldSha && !submodule ? source(r.dir, r.oldSha, r.oldPath) : null,
    r.newSha && !submodule ? source(r.dir, r.newSha, r.path) : null,
  ]);
  const [before, after] = await Promise.all([
    old && tokensIn(old, r.oldPath, rangesOf(hunks, 'o')),
    now && tokensIn(now, r.path, rangesOf(hunks, 'n')),
  ]);
  const longest = Math.max(...hunks.map((h) => Math.max(...h.lines.map((l) => width(l.text)))));
  return { kind: 'text', hunks: buildHunks(hunks, before, after), newTotal: now?.lines.length ?? 0, longest };
}

export async function readLines({ dir, sha, path, from, to, cut }: LinesRequest): Promise<Token[][]> {
  const file = await source(dir, sha, path);
  const lines = (await tokensIn(file, path, [{ from, to }])).slice(from - 1, Math.min(to, file.lines.length));
  return cut ? lines.map(cutLine) : lines;
}

function cutLine(tokens: Token[]): Token[] {
  let room = LONGEST_LINE;
  const kept: Token[] = [];
  for (const [text, cls] of tokens) {
    if (text.length > room) return [...kept, [text.slice(0, room).toWellFormed(), cls], ['…', 'm']];
    kept.push([text, cls]);
    room -= text.length;
  }
  return tokens;
}

export async function describeFile({ dir, sha, path, size }: FileRequest): Promise<CodeFile> {
  if (IMAGE.test(path)) return { kind: 'image', sha };
  if (size > LARGEST_FILE) return { kind: 'large', sha };
  const { lines, binary } = await source(dir, sha, path);
  if (binary) return { kind: 'binary', sha };
  const longest = lines.reduce((most, line) => Math.max(most, width(line)), 0);
  return { kind: 'text', sha, total: lines.length, longest: Math.min(longest, LONGEST_LINE) };
}

export async function compareLines({
  path,
  above,
  before,
  after,
}: SuggestionRequest): Promise<Pick<Suggestion, 'before' | 'after'>> {
  const lead = above.slice(-LEAD_IN);
  const [old, now] = await Promise.all([
    highlight([...lead, ...before].join('\n'), path),
    highlight([...lead, ...after].join('\n'), path),
  ]);
  const at = (i: number) => lead.length + i + 1;
  const plain: PlainLine[] = [
    ...before.map((text, i): PlainLine => ({ t: '-', o: at(i), n: null, text })),
    ...after.map((text, i): PlainLine => ({ t: '+', o: null, n: at(i), text })),
  ];
  const [hunk] = buildHunks([{ context: '', oldStart: 1, newStart: 1, lines: plain }], old, now);
  const side = (t: '-' | '+') => (hunk?.lines ?? []).filter((l) => l.t === t).map((l) => l.s);
  return { before: side('-'), after: side('+') };
}
