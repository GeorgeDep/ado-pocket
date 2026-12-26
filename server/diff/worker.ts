import {
  compareLines,
  computeDiff,
  type DiffRequest,
  describeFile,
  type FileRequest,
  type LinesRequest,
  readLines,
  type SuggestionRequest,
} from './compute';

declare const self: Worker;

export type Task =
  | { op: 'diff'; args: DiffRequest }
  | { op: 'lines'; args: LinesRequest }
  | { op: 'file'; args: FileRequest }
  | { op: 'suggestion'; args: SuggestionRequest };
export type Job = { id: number } & Task;
export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

const run = (job: Job) => {
  if (job.op === 'diff') return computeDiff(job.args);
  if (job.op === 'lines') return readLines(job.args);
  if (job.op === 'file') return describeFile(job.args);
  return compareLines(job.args);
};

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const value = await run(data);
    self.postMessage({ id: data.id, ok: true, value } satisfies Reply);
  } catch (e) {
    self.postMessage({ id: data.id, ok: false, error: (e as Error).message } satisfies Reply);
  }
};
