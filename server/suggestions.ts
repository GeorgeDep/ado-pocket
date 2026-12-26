import { createHash } from 'node:crypto';
import { suggestionsIn } from '../shared/suggestions';
import type { Suggestion } from '../shared/types';
import * as api from './ado/api';
import { AdoError } from './ado/client';
import { anchor, branchName, isHuman } from './ado/map';
import type { RawIteration, RawThread } from './ado/raw';
import { suggestionDiff } from './diff';
import { ensureCommits, readBlob } from './git';

const BOM = /^\uFEFF/;

type Place = { sha: string; path: string; start: number; end: number };
type Found = Pick<Suggestion, 'id' | 'thread' | 'comment' | 'line' | 'end'> & {
  path: string;
  above: string[];
  before: string[];
  after: string[];
  edited: string | null;
};

const rows = (text: string) => text.replace(BOM, '').match(/[^\n]*\n|[^\n]+$/g) ?? [];
const ending = (row = '') => /\r?\n$/.exec(row)?.[0] ?? '';
const plain = (row: string) => row.slice(0, row.length - ending(row).length);

export function replaceLines(text: string, start: number, end: number, lines: string[]): string {
  const all = rows(text);
  const replaced = all.slice(start - 1, end);
  const eol = ending([...replaced, ...all].find(ending)) || '\n';
  const middle = lines.length > 0 ? lines.join(eol) + ending(replaced.at(-1)) : '';
  return (BOM.exec(text)?.[0] ?? '') + [...all.slice(0, start - 1), middle, ...all.slice(end)].join('');
}

async function readFile(repoId: string, { sha, path }: Place) {
  const bytes = await readBlob(repoId, `${sha}:${path}`).then(Buffer.from, () => null);
  if (!bytes) return null;
  const text = bytes.toString();
  return { text, exact: Buffer.from(text).equals(bytes) };
}

function commentedOn(t: RawThread, iterations: RawIteration[]): Place | null {
  const now = anchor(t);
  if (!now || !('side' in now)) return null;
  const { iterationContext, trackingCriteria: tracked } = t.pullRequestThreadContext ?? {};
  const seen =
    iterations.find((i) => i.id === iterationContext?.secondComparingIteration) ??
    iterations.findLast((i) => i.createdDate <= t.publishedDate);
  if (!seen) return null;
  const left = now.side === 'left';
  const start = left ? tracked?.origLeftFileStart : tracked?.origRightFileStart;
  const end = left ? tracked?.origLeftFileEnd : tracked?.origRightFileEnd;
  return {
    sha: (left ? seen.commonRefCommit : seen.sourceRefCommit).commitId,
    path: tracked?.origFilePath?.replace(/^\//, '') || now.path,
    start: start?.line ?? now.start,
    end: start ? Math.max(start.line, end?.line ?? 0) : now.end,
  };
}

async function find(ref: api.PrRef): Promise<{ head: string; found: Found[] }> {
  const iterations = await api.rawIterations(ref);
  const latest = iterations.at(-1);
  if (!latest) return { head: '', found: [] };
  const head = latest.sourceRefCommit.commitId;
  const threads = (await api.rawThreads(ref, latest.id)).filter(isHuman).flatMap((t) => {
    const blocks = t.comments
      .filter((c) => !c.isDeleted && c.commentType !== 'system')
      .flatMap((c) => suggestionsIn(c.content ?? '').map((b) => ({ comment: c.id, ...b })));
    const then = commentedOn(t, iterations);
    return blocks.length > 0 && then ? [{ t, blocks, then }] : [];
  });
  if (threads.length > 0)
    await ensureCommits(ref.repoId, [...new Set([head, ...threads.map((t) => t.then.sha)])]);

  const found = await Promise.all(
    threads.map(async ({ t, blocks, then }) => {
      const at = anchor(t);
      const now = at && 'side' in at && at.side === 'right' ? { ...at, sha: head } : null;
      const [old, file] = await Promise.all([readFile(ref.repoId, then), now && readFile(ref.repoId, now)]);
      const lines = rows(old?.text ?? '').map(plain);
      const before = lines.slice(then.start - 1, then.end);
      const same = (other: string[]) => JSON.stringify(other) === JSON.stringify(before);
      const current = now && file?.exact ? rows(file.text).slice(now.start - 1, now.end) : [];
      const fits = now && file && current.length > 0 && same(current.map(plain));
      return blocks.map(({ comment, line, end, lines: after }): Found => {
        const shown = [t.id, comment, line, head, now?.path, now?.start, before, after];
        return {
          id: createHash('sha256').update(JSON.stringify(shown)).digest('hex'),
          thread: t.id,
          comment,
          line,
          end,
          path: now?.path ?? then.path,
          above: lines.slice(0, then.start - 1),
          before,
          after,
          edited: fits && !same(after) ? replaceLines(file.text, now.start, now.end, after) : null,
        };
      });
    }),
  );
  return { head, found: found.flat() };
}

export async function suggestions(ref: api.PrRef): Promise<Suggestion[]> {
  const { head, found } = await find(ref);
  if (found.length === 0) return [];
  const pr = await api.rawPr(ref);
  const branch = pr.status === 'active' ? await api.sourceBranch(pr).catch(() => null) : null;
  const open = branch?.canPush === true && branch.head === head;
  return Promise.all(
    found.map(async ({ id, thread, comment, line, end, path, above, before, after, edited }) => ({
      id,
      thread,
      comment,
      line,
      end,
      ...(await suggestionDiff({ path, above, before, after })),
      canApply: open && edited !== null,
    })),
  );
}

export async function applySuggestion(ref: api.PrRef, id: string): Promise<void> {
  const pr = await api.rawPr(ref);
  if (pr.status !== 'active') throw new AdoError('This pull request is closed', 409);
  const [{ head, found }, branch] = await Promise.all([find(ref), api.sourceBranch(pr)]);
  if (!branch.canPush)
    throw new AdoError(`You are not allowed to push to ${branchName(pr.sourceRefName)}`, 403);
  const chosen = found.find((s) => s.id === id);
  if (!chosen || chosen.edited === null || branch.head !== head)
    throw new AdoError('The code or the suggestion has changed, so nothing was applied', 409);
  const { path, edited: text, thread } = chosen;
  await api.pushFile(branch, { head, path, text, message: `Apply suggestion to ${path}` });
  await api.setThreadStatus(ref, thread, 'fixed').catch((e: Error) => {
    throw new AdoError(`The change was committed, but its thread is still open: ${e.message}`, 502);
  });
}
