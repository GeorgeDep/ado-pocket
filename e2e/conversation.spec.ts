import type { Locator, Page } from '@playwright/test';
import { expect, test } from './app';

type App = Parameters<Parameters<typeof test>[2]>[0]['app'];

const items = (page: Page) => page.locator('.timeline > *');
const thread = (page: Page, id: number) => page.locator(`.timeline [data-thread="${id}"]`);
const topOf = async (el: Locator) => (await el.boundingBox())?.y ?? Number.NaN;
/** Browsers scroll by whole pixels, so what is held can be off by a part of one. */
const expectAt = async (el: Locator, at: number) =>
  expect(Math.abs((await topOf(el)) - at)).toBeLessThanOrEqual(1);
const refresh = (page: Page) => page.evaluate(() => fetch('/api/refresh', { method: 'POST' }));

async function longTalk(app: App) {
  const ids: number[] = [];
  for (let i = 0; i < 12; i++) {
    const says = `Remark ${i + 1}\n\n${'It could read a little better than it does now. '.repeat(4)}`;
    ids.push(await app.addThread(101, says, 40 - i));
  }
  return ids;
}

async function readAt(page: Page, id: number) {
  await expect(thread(page, id)).toBeVisible();
  await thread(page, id).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  return topOf(thread(page, id));
}

test('shows the newest first, and the oldest first at once when told to', async ({ app, page, isMobile }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('prefs')) localStorage.setItem('prefs', JSON.stringify({ colors: 'github' }));
  });
  const older = await app.addThread(101, 'Older', 9);
  await app.addThread(101, 'Newer', 8);
  await app.addReply(101, older, 'Answered just now');
  await app.open('/');
  await page.evaluate(async () => {
    for (const [id, content] of [
      ['d1', 'First draft'],
      ['d2', 'Second draft'],
    ]) {
      await fetch(`/api/prs/101/drafts/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ anchor: null, content }),
      });
    }
  });
  await page.goto(`${app.url}/pr/101`);
  const said = ['Second draft', 'First draft', 'Answered just now', 'pushed', 'stay a number', 'Newer'];
  await expect(items(page)).toContainText(['Comment', ...said]);
  await expect(thread(page, older).locator('.comment')).toContainText(['Older', 'Answered just now']);
  const box = page.locator('.timeline > .composer').getByLabel('Comment');
  await box.fill('Not finished');

  if (isMobile) await page.goBack();
  await page.getByRole('button', { name: 'Settings' }).locator('visible=true').click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await expect(sheet.getByLabel('Newest comments first')).toBeChecked();
  await sheet.getByText('Newest comments first').click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  if (isMobile) await page.goForward();
  const before = ['Older', 'Newer', 'stay a number', 'pushed', 'First draft', 'Second draft', 'Comment'];
  await expect(items(page)).toContainText(before);
  await expect(box).toHaveValue('Not finished');
  await page.reload();
  await expect(items(page)).toContainText(before);
});

test('nothing moves for someone who reads', async ({ app }) => {
  const ids = await longTalk(app);
  const page = await app.open('/pr/101');
  const [read = 0, other = 0] = [ids[6], ids[1]];
  const at = await readAt(page, read);
  const added = await app.addThread(101, 'Out of nowhere');
  await refresh(page);
  await expect(thread(page, added)).toBeAttached();
  await expectAt(thread(page, read), at);
  await app.addReply(101, read, 'A reply to what is being read');
  await app.addReply(101, other, 'A reply to an old one');
  await refresh(page);
  await expect(thread(page, other)).toContainText('A reply to an old one');
  await expect(thread(page, read)).toContainText('A reply to what is being read');
  await expectAt(thread(page, read), at);
});

test('what is being written stays in place and keeps the keyboard', async ({ app }) => {
  const ids = await longTalk(app);
  const page = await app.open('/pr/101');
  const [read = 0] = [ids[6]];
  await readAt(page, read);
  await thread(page, read).getByRole('button', { name: 'Reply' }).click();
  const field = thread(page, read).getByLabel('Reply');
  await field.fill('Half a sen');
  await page.waitForTimeout(300);
  const at = await topOf(field);
  const added = await app.addThread(101, 'Out of nowhere');
  await app.addReply(101, read, 'Someone was faster');
  await refresh(page);
  await expect(thread(page, added)).toBeAttached();
  await expect(thread(page, read)).toContainText('Someone was faster');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Half a sen');
  await expectAt(field, at);
});

test('answering and resolving keep the place, and the answer brings the thread up the next time', async ({
  app,
}) => {
  const ids = await longTalk(app);
  const page = await app.open('/pr/101');
  const [read = 0, next = 0] = [ids[6], ids[5]];
  await readAt(page, read);
  await thread(page, read).getByRole('button', { name: 'Reply' }).click();
  await thread(page, read).getByLabel('Reply').fill('Done');
  await page.waitForTimeout(300);
  const at = await topOf(thread(page, read));
  await thread(page, read).locator('.composer').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(thread(page, read).locator('.comment')).toHaveCount(2);
  await expect(thread(page, read)).toBeInViewport();
  await expectAt(thread(page, read), at);
  const resolved = await readAt(page, next);
  await thread(page, next).getByRole('button', { name: 'Resolve' }).click();
  await expect(thread(page, next)).toHaveClass(/folded/);
  await page.waitForTimeout(300);
  await expectAt(thread(page, next), resolved);
  await page.reload();
  await expect(items(page).nth(1)).toContainText('Done');
});

test('a comment that is sent appears under the box, in view', async ({ app }) => {
  await longTalk(app);
  const page = await app.open('/pr/101');
  const box = items(page).first().getByLabel('Comment');
  await expect(box).toBeVisible();
  await box.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await box.fill('Looks good to me');
  await items(page).first().getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(items(page).nth(1)).toContainText('Looks good to me');
  await expect(items(page).nth(1)).toBeInViewport({ ratio: 1 });
  await expect(box).toHaveValue('');
});
