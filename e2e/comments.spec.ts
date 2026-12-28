import type { Page } from '@playwright/test';
import { expect, test } from './app';

const talk = (page: Page) => page.locator('.ticket-talk');
const box = (page: Page) => talk(page).getByRole('textbox', { name: 'Comment', exact: true });
const comments = (page: Page) => talk(page).locator('article');
const send = (page: Page) => talk(page).getByRole('button', { name: 'Comment', exact: true }).first();
const menuOf = (page: Page, text: string) =>
  comments(page).filter({ hasText: text }).getByRole('button', { name: 'Comment' });
const panel = (page: Page) => page.locator('.ticket-pane');
const widthOf = async (page: Page) => (await panel(page).boundingBox())?.width ?? 0;
const isBeside = async (page: Page) => {
  const [story, said] = [await page.locator('.ticket-story').boundingBox(), await talk(page).boundingBox()];
  return (said?.x ?? 0) >= (story?.x ?? 0) + (story?.width ?? 0) - 1;
};

async function drag(page: Page, to: number, release = true) {
  const { x = 0 } = (await panel(page).boundingBox()) ?? {};
  await page.mouse.move(x, 600);
  await page.mouse.down();
  await page.mouse.move((x + to) / 2, 600, { steps: 6 });
  await page.mouse.move(to, 600, { steps: 6 });
  if (release) await page.mouse.up();
}

test('writes a comment from the keyboard, with a mention, and it is there at once', async ({ app }) => {
  const page = await app.open('/items/4323');
  await expect(comments(page)).toHaveCount(1);
  await box(page).focus();
  await page.keyboard.type('Thanks @an');
  await expect(talk(page).locator('.mentions')).toBeVisible();
  await talk(page).locator('.mentions').getByRole('button', { name: 'Ana Torres' }).click();
  await page.keyboard.type('- **done**');
  await page.keyboard.press('Control+Enter');
  await expect(comments(page).first()).toContainText('Thanks @Ana Torres - done');
  await expect(comments(page)).toHaveCount(2);
  await expect(box(page)).toHaveValue('');
  const [write] = await app.writes();
  expect(write?.body.text).toMatch(/^Thanks @<[0-9A-F-]{36}> - \*\*done\*\*$/);
});

test('keeps the text when sending fails, and writes it once', async ({ app }) => {
  const page = await app.open('/items/4326');
  await box(page).fill('Only once');
  await app.loseAnswers(true);
  await send(page).click();
  await expect(page.getByText('The answer got lost.')).toBeVisible();
  await expect(box(page)).toHaveValue('Only once');
  await expect(comments(page)).toHaveCount(0);
  await app.loseAnswers(false);
  await page.goto(`${app.url}/board`);
  await page.goto(`${app.url}/items/4326`);
  await expect(box(page)).toHaveValue('Only once');
  await send(page).dblclick();
  await expect(comments(page)).toHaveCount(1);
  await page.reload();
  await expect(comments(page)).toHaveCount(1);
  expect(await app.writes()).toHaveLength(1);
});

test('edits and deletes only own comments, and asks before deleting', async ({ app }) => {
  const page = await app.open('/items/4322');
  await expect(comments(page)).toHaveCount(9);
  await expect(menuOf(page, 'Nice!')).toHaveCount(0);
  await expect(talk(page).getByRole('button', { name: 'Comment', exact: true })).toHaveCount(3);

  await menuOf(page, 'the tablet is fixed').click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = talk(page).getByRole('textbox', { name: 'Edit comment' });
  await expect(edit).toHaveValue('@Priya Shah thanks, the tablet is **fixed**. Can you try again?');
  await edit.fill('@Priya Shah thanks, the tablet is **really fixed**.');
  await page.reload();
  await expect(edit).toHaveValue('@Priya Shah thanks, the tablet is **really fixed**.');
  await talk(page).getByRole('button', { name: 'Save' }).click();
  await expect(comments(page).filter({ hasText: 'really fixed' })).toContainText('edited');
  const [write] = await app.writes();
  expect(write?.body.text).toContain('data-vss-mention="version:2.0,');
  expect(write?.body.text).toContain('<strong>really fixed</strong>');

  await menuOf(page, 'really fixed').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const ask = page.getByRole('dialog', { name: 'Delete comment?' });
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(comments(page)).toHaveCount(9);
  await menuOf(page, 'really fixed').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(comments(page)).toHaveCount(8);
  await expect(ask).toHaveCount(0);
});

for (const access of ['reader', 'no right to edit']) {
  test(`shows no box to someone who may only read: ${access}`, async ({ app }) => {
    await (access === 'reader' ? app.boardAccess('reader') : app.deny(32));
    const page = await app.open('/items/4322');
    await expect(comments(page)).toHaveCount(9);
    await expect(box(page)).toHaveCount(0);
    await expect(talk(page).getByRole('button', { name: 'Comment', exact: true })).toHaveCount(0);
    await page.goto(`${app.url}/items/4326`);
    await expect(page.getByRole('heading', { name: 'Explain why a voucher was refused' })).toBeVisible();
    await expect(talk(page)).toHaveCount(0);
  });
}

test('a key right after a mention lands behind it', async ({ app }) => {
  const page = await app.open('/items/4323');
  await box(page).fill('Thanks @an');
  const ana = talk(page).locator('.mentions').getByRole('button', { name: 'Ana Torres' });
  await ana.evaluate((el: HTMLElement) => {
    el.click();
    document.execCommand('insertText', false, '- ');
    document.execCommand('insertText', false, 'done');
  });
  await expect(box(page)).toHaveValue('Thanks @Ana Torres - done');
});

test('pictures leave what is typed while they are on their way', async ({ app }) => {
  const page = await app.open('/items/4323');
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route('**/attachments?*', async (route) => {
    await held;
    await route.continue();
  });
  await box(page).fill('Look: ');
  await talk(page)
    .locator('input[type=file]')
    .setInputFiles(
      ['One', 'Two'].map((name) => ({
        name: `${name}.png`,
        mimeType: 'image/png',
        buffer: Buffer.from(name),
      })),
    );
  await box(page).press('End');
  await page.keyboard.type('both are new');
  arrive();
  await expect(box(page)).toHaveValue(/^Look: both are new\n!\[\]\(.+One\.png\)\n!\[\]\(.+Two\.png\)\n$/);
});

test('adds a picture to a comment', async ({ app }) => {
  const page = await app.open('/items/4326');
  await talk(page)
    .locator('input[type="file"]')
    .setInputFiles({ name: 'My shot.png', mimeType: 'image/png', buffer: Buffer.from('picture') });
  await expect(box(page)).toHaveValue(/!\[\]\(http.+\/_apis\/wit\/attachments\/.+fileName=My-shot\.png\)/);
  await send(page).click();
  await expect(comments(page).getByRole('button', { name: 'Open image' })).toBeVisible();
});

test('puts the comments beside a wide ticket, and remembers its width', async ({ app }) => {
  const page = await app.open('/items/4322');
  await expect(comments(page)).toHaveCount(9);
  expect(await isBeside(page)).toBe(false);
  await drag(page, 380);
  expect(Math.round(await widthOf(page))).toBe(1060);
  expect(await isBeside(page)).toBe(true);
  const title = page.getByRole('heading', { name: 'Pay with a saved card' });
  await talk(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(title).toBeInViewport();
  await expect(comments(page).last()).toBeInViewport();

  await page.reload();
  await expect(comments(page)).toHaveCount(9);
  expect(Math.round(await widthOf(page))).toBe(1060);
  await page.setViewportSize({ width: 1200, height: 900 });
  expect(Math.round(await widthOf(page))).toBe(900);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(Math.round(await widthOf(page))).toBe(1060);
  await drag(page, 1400);
  expect(Math.round(await widthOf(page))).toBe(430);
  await drag(page, 5);
  expect(Math.round(await widthOf(page))).toBe(1140);
});

test('a double click makes a ticket as wide as it gets, and the next one takes that back', async ({
  app,
}) => {
  const page = await app.open('/items/4322');
  await expect(comments(page)).toHaveCount(9);
  const before = await widthOf(page);
  const handle = panel(page).locator('> .resizer');
  await handle.dblclick();
  expect(Math.round(await widthOf(page))).toBe(1140);
  await handle.dblclick();
  expect(await widthOf(page)).toBe(before);
  await drag(page, 5);
  await page.reload();
  await handle.dblclick();
  expect(await widthOf(page)).toBe(before);
});

test('what is read and written stays in place while the comments go beside and back', async ({ app }) => {
  const page = await app.open('/items/4322');
  await expect(comments(page)).toHaveCount(9);
  const read = comments(page).filter({ hasText: 'This is what comes back' });
  await read.evaluate((el) => el.scrollIntoView());
  const topOf = async () => Math.round((await read.boundingBox())?.y ?? 0);
  const top = await topOf();
  await drag(page, 380, false);
  expect(await isBeside(page)).toBe(true);
  expect(Math.abs((await topOf()) - top)).toBeLessThanOrEqual(2);
  await page.mouse.move(800, 600, { steps: 4 });
  expect(await isBeside(page)).toBe(false);
  expect(Math.abs((await topOf()) - top)).toBeLessThanOrEqual(2);
  await page.mouse.up();

  await box(page).click();
  await page.keyboard.type('Half a sentence');
  await drag(page, 380);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toBeInViewport({ ratio: 1 });
  await drag(page, 900);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.type(', and the rest');
  await expect(box(page)).toHaveValue('Half a sentence, and the rest');
});
