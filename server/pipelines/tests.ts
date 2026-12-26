import type { FailedTest, FailedTests, Stage, TestFailure } from '../../shared/types';
import { ado, adoFetch } from '../ado/client';
import type { List } from '../ado/raw';
import { config } from '../config';
import { mapLimited } from '../limited';
import { timeline } from './ado';
import { stagesOf } from './map';

const base = `${config.adoProject}/_apis/test`;
const FAILURES = 'Failed,Error,Timeout,Aborted';
const PAGE = 1000;
const MOST_PAGES = 5;
const LISTED = 500;
const MESSAGE = 600;
const LOOKED_UP = 50;
const CONCURRENCY = 8;
const REMEMBERED = 200;
const PICTURE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

type Attempt = { attempt?: number };
export type RawTestRun = {
  id: number;
  name: string;
  state?: string;
  totalTests?: number;
  passedTests?: number;
  lastUpdatedDate?: string;
  pipelineReference?: {
    stageReference?: Attempt & { stageName?: string };
    phaseReference?: Attempt & { phaseName?: string };
    jobReference?: Attempt & { jobName?: string };
  };
};
type RawOutcome = {
  id: number;
  outcome?: string;
  errorMessage?: string;
  stackTrace?: string;
  resultGroupType?: 'none' | 'rerun' | 'dataDriven' | 'orderedTest' | 'generic';
  subResults?: RawOutcome[];
};
export type RawTestResult = RawOutcome & {
  testCaseTitle?: string;
  testCase?: { name?: string };
  automatedTestName?: string;
};
export type RawTestAttachment = { id: number; fileName: string };

async function pages<T>(path: string, query: Record<string, string | boolean>): Promise<T[]> {
  const all: T[] = [];
  for (let page = 0; page < MOST_PAGES; page++) {
    const { value } = await ado<List<T>>(path, {
      query: { ...query, $top: PAGE, $skip: all.length },
      refusable: true,
    });
    all.push(...value);
    if (value.length < PAGE) break;
  }
  return all;
}

const resultOf = (run: number, id: number) =>
  ado<RawTestResult>(`${base}/Runs/${run}/results/${id}`, {
    query: { detailsToInclude: 'subResults' },
    refusable: true,
  });

const failed = (r: RawOutcome) => FAILURES.split(',').includes(r.outcome ?? '');

/** A test that ran several times, or with several inputs, can carry its errors only on those. */
export function errorOf(r: RawOutcome): { message: string; stack: string } {
  const own = { message: r.errorMessage?.trim() ?? '', stack: r.stackTrace?.trimEnd() ?? '' };
  if (own.message || own.stack) return own;
  const within = (r.subResults ?? []).filter(failed).map(errorOf);
  const told = r.resultGroupType === 'rerun' ? within.slice(-1) : within;
  const join = (parts: string[]) => parts.filter(Boolean).join('\n\n');
  return { message: join(told.map((e) => e.message)), stack: join(told.map((e) => e.stack)) };
}

export function nameOf(r: RawTestResult): { name: string; suite: string } {
  const full = r.automatedTestName ?? '';
  const name = r.testCaseTitle || r.testCase?.name || full;
  return { name, suite: full.endsWith(`.${name}`) ? full.slice(0, -name.length - 1) : '' };
}

const attemptsOf = ({ pipelineReference: p }: RawTestRun) => [
  p?.stageReference?.attempt ?? 1,
  p?.phaseReference?.attempt ?? 1,
  p?.jobReference?.attempt ?? 1,
];
const later = (a: number[], b: number[]) => a.map((n, i) => n - (b[i] ?? 0)).find((gap) => gap !== 0) ?? 0;
const stageRef = (r: RawTestRun) => r.pipelineReference?.stageReference?.stageName ?? '';

/** Leaves out what an earlier attempt of a job published, also while the next attempt has yet to publish. */
export function latestAttempts(runs: RawTestRun[], stages: Stage[]): RawTestRun[] {
  const jobOf = ({ pipelineReference: p }: RawTestRun) =>
    JSON.stringify([p?.stageReference?.stageName, p?.phaseReference?.phaseName, p?.jobReference?.jobName]);
  return [...Map.groupBy(runs, jobOf).values()].flatMap((own) => {
    const [newest = []] = own.map(attemptsOf).sort((a, b) => later(b, a));
    const stage = stages.find((s) => s.ref === stageRef(own[0] as RawTestRun));
    const again = stage && ['queued', 'waiting', 'running'].includes(stage.state);
    if (again && stage.attempt > (newest[0] ?? 1)) return [];
    return own.filter((r) => later(attemptsOf(r), newest) === 0);
  });
}

const remembered = new Map<string, FailedTest[]>();

async function failuresIn(run: RawTestRun): Promise<FailedTest[]> {
  if (run.totalTests !== undefined && run.totalTests === run.passedTests) return [];
  const key = `${run.id} ${run.lastUpdatedDate}`;
  const known = remembered.get(key);
  if (known) return known;
  const results = await pages<RawTestResult>(`${base}/Runs/${run.id}/results`, { outcomes: FAILURES });
  const silent = results.filter((r) => !r.errorMessage).slice(0, LOOKED_UP);
  const messages = new Map(
    await mapLimited(silent, CONCURRENCY, async (r) => {
      const message = await resultOf(run.id, r.id).then(
        (whole) => errorOf(whole).message,
        () => null,
      );
      return [r.id, message] as const;
    }),
  );
  const failures = results.map((r) => ({
    run: run.id,
    id: r.id,
    ...nameOf(r),
    message: (r.errorMessage?.trim() || messages.get(r.id) || '').replace(/\n\s*\n/g, '\n').slice(0, MESSAGE),
  }));
  if (run.state === 'Completed' && run.lastUpdatedDate && ![...messages.values()].includes(null)) {
    remembered.set(key, failures);
    const oldest = remembered.keys().next().value;
    if (remembered.size > REMEMBERED && oldest !== undefined) remembered.delete(oldest);
  }
  return failures;
}

export async function failedTests(build: number): Promise<FailedTests> {
  const [runs, records] = await Promise.all([
    pages<RawTestRun>(`${base}/runs`, {
      buildUri: `vstfs:///Build/Build/${build}`,
      includeRunDetails: true,
    }),
    timeline(build),
  ]);
  const stages = stagesOf(records, []);
  const found = await mapLimited(latestAttempts(runs, stages), CONCURRENCY, async (run) => ({
    stage: stages.find((s) => s.ref === stageRef(run))?.name ?? '',
    tests: await failuresIn(run),
  }));
  const failing = found.filter((f) => f.tests.length > 0);
  const several = new Set(failing.map((f) => f.stage)).size > 1;
  const all = failing.flatMap(({ stage, tests }) =>
    tests.map((t) => ({ ...t, suite: [several && stage, t.suite].filter(Boolean).join(', ') || stage })),
  );
  return { tests: all.slice(0, LISTED), total: all.length };
}

export async function testFailure(run: number, id: number): Promise<TestFailure> {
  const [result, attachments] = await Promise.all([
    resultOf(run, id),
    ado<List<RawTestAttachment>>(`${base}/Runs/${run}/Results/${id}/attachments`, { refusable: true }).then(
      (list) => list.value,
      () => [],
    ),
  ]);
  return {
    ...nameOf(result),
    ...errorOf(result),
    pictures: attachments
      .filter((a) => PICTURE.test(a.fileName))
      .map((a) => ({ id: a.id, name: a.fileName })),
  };
}

export const testPicture = (run: number, id: number, attachment: number) =>
  adoFetch(`${base}/Runs/${run}/Results/${id}/attachments/${attachment}`, {
    accept: 'application/octet-stream',
    refusable: true,
  });
