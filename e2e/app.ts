import { spawn } from 'node:child_process';
import { test as base, type Locator, type Page, type TestInfo } from '@playwright/test';

type Write = { method: string; path: string; body: Record<string, unknown> };
type App = {
  url: string;
  setupLink: () => Promise<string>;
  writes: () => Promise<Write[]>;
  deny: (...permissions: number[]) => Promise<unknown>;
  commit: (branch: string, path: string) => Promise<unknown>;
  editPr: (pr: number, how: { draft?: string; status?: string; refusal?: string }) => Promise<unknown>;
  boardAccess: (access: 'refused' | 'off' | 'reader') => Promise<unknown>;
  loseAnswers: (lost: boolean) => Promise<unknown>;
  addTicket: (id: number, title: string) => Promise<unknown>;
  changeTicket: (id: number, fields: Record<string, string>) => Promise<unknown>;
  addThread: (pr: number, says?: string, hoursAgo?: number) => Promise<number>;
  addReply: (pr: number, thread: number, says: string) => Promise<unknown>;
  addComment: (ticket: number, says: string) => Promise<unknown>;
  open: (path: string) => Promise<Page>;
};

type MacApp = { url: string; code: () => Promise<string> };

/** Notices the column at once, because a card that is still at the edge is soon carried on to the next. */
export const reached = (page: Page, column: string) =>
  page.waitForFunction(
    (name) =>
      document
        .querySelector('.screen[data-place="here"] .board-names [aria-selected="true"]')
        ?.textContent?.startsWith(name),
    column,
  );

/** Where something is once a frame is drawn: before that the app may still have to put it back. */
export const drawnAt = (el: Locator) =>
  el.evaluate(
    (node) =>
      new Promise<{ x: number; y: number; width: number }>((resolve) => {
        new ResizeObserver((_, observer) => {
          observer.disconnect();
          const { x, y, width } = node.getBoundingClientRect();
          resolve({ x, y, width });
        }).observe(node);
      }),
  );

const FIRST_PORT = 21_000;
const PORTS_PER_WORKER = 200;
const WORKERS_PER_PROJECT = 16;
let used = 0;
const nextPorts = ({ parallelIndex, project, config }: TestInfo) => {
  const browser = config.projects.findIndex((p) => p.name === project.name);
  const slot = browser * WORKERS_PER_PROJECT + (parallelIndex % WORKERS_PER_PROJECT);
  const first = FIRST_PORT + slot * PORTS_PER_WORKER + ((used++ * 2) % PORTS_PER_WORKER);
  return [first, first + 1] as const;
};

async function answering(ask: () => Promise<unknown>) {
  for (let i = 0; i < 100; i++) {
    const up = await ask().then(
      () => true,
      () => false,
    );
    if (up) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

export const test = base.extend<{ app: App; macApp: MacApp; problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await use(problems);
      if (problems.length > 0) throw new Error(`Page errors:\n${problems.join('\n')}`);
    },
    { auto: true },
  ],
  app: async ({ page, context }, use, info) => {
    const [port, control] = nextPorts(info);
    const url = `http://localhost:${port}`;
    const server = spawn('bun', ['e2e/server.ts'], {
      env: { ...process.env, PORT: String(port), CONTROL_PORT: String(control), ORIGIN: url },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const ask = (path: string) => fetch(`http://127.0.0.1:${control}${path}`);
    await answering(() => ask('/'));
    await use({
      url,
      setupLink: async () => (await ask('/setup-link')).text(),
      writes: async () => (await ask('/writes')).json() as Promise<Write[]>,
      deny: (...permissions) => ask(`/deny?${permissions.map((p) => `permission=${p}`).join('&')}`),
      commit: (branch, path) => ask(`/commit?${new URLSearchParams({ branch, path })}`),
      editPr: (pr, how) => ask(`/edit?${new URLSearchParams({ pr: `${pr}`, ...how })}`),
      boardAccess: (access) => ask(`/boards?access=${access}`),
      loseAnswers: (lost) => ask(`/lose?answers=${lost}`),
      addTicket: (id, title) => ask(`/ticket?${new URLSearchParams({ id: `${id}`, title })}`),
      changeTicket: (id, fields) => ask(`/change?${new URLSearchParams({ id: `${id}`, ...fields })}`),
      addThread: async (pr, says = 'One more thing', hoursAgo = 0) => {
        const asked = new URLSearchParams({ pr: `${pr}`, says, hoursAgo: `${hoursAgo}` });
        return Number(await (await ask(`/thread?${asked}`)).text());
      },
      addReply: (pr, thread, says) =>
        ask(`/reply?${new URLSearchParams({ pr: `${pr}`, thread: `${thread}`, says })}`),
      addComment: (ticket, says) => ask(`/comment?${new URLSearchParams({ ticket: `${ticket}`, says })}`),
      open: async (path) => {
        const [name = '', value = ''] = (await (await ask('/session')).text()).split('=');
        await context.addCookies([{ name, value, url }]);
        await page.goto(url + path);
        return page;
      },
    });
    server.kill();
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the names of the fixtures from here
  macApp: async ({}, use, info) => {
    const [, control] = nextPorts(info);
    const server = spawn('bun', ['e2e/phone-server.ts'], {
      env: { ...process.env, CONTROL_PORT: String(control) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const ask = async (path: string) => (await fetch(`http://127.0.0.1:${control}${path}`)).text();
    await answering(() => ask('/'));
    await use({ url: await ask('/address'), code: () => ask('/code') });
    server.kill();
  },
});
export { expect } from '@playwright/test';

/** Makes the page believe that it is an app on an iPhone's Home Screen. */
export const installed = (page: Page) =>
  page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
