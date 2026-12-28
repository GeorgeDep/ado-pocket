import { afterAll, beforeEach, expect, test } from 'bun:test';
import { forgetPermissions } from '../server/ado/permissions';
import { htmlToMarkdown, markdownToHtml, survivesEditing } from '../server/board/text';
import type { SavedTicketComment, Ticket } from '../shared/types';
import { ado } from './env';
import { ana, me } from './fake-ado';
import { harness } from './harness';

const { cookie, request, close } = harness('ticket-comments');
const { boards, state } = ado;
const ORIGIN = 'http://localhost:9999';
const TICKET = 4600;
const EDIT_TICKETS = 32;
const atAna = `<a href="#" data-vss-mention="version:2.0,${ana.id}">@Ana Torres - Acme</a>`;

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  request(`/api/tickets/${TICKET}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const read = async () =>
  (await (await request(`/api/tickets/${TICKET}`, { headers: { cookie } })).json()) as Ticket;
const failure = async (res: Response) => ({
  status: res.status,
  ...((await res.json()) as { error: string }),
});
const raw = () => boards.commentsOf(TICKET).filter((c) => !c.isDeleted);
const idBy = (name: string) => raw().find((c) => c.createdBy.displayName.startsWith(name))?.id ?? 0;

const allowAll = () => {
  boards.state.access = 'full';
  boards.state.loseAnswers = false;
  state.denied = new Set();
  forgetPermissions();
};

afterAll(() => {
  allowAll();
  boards.tickets.delete(TICKET);
  close();
});
beforeEach(async () => {
  allowAll();
  await request('/api/refresh', { method: 'POST', headers: { cookie, origin: ORIGIN } });
  boards.add({
    id: TICKET,
    type: 'Bug',
    title: 'Talked about',
    state: 'New',
    comments: [
      { by: ana, hoursAgo: 3, text: '<div>Is it done?</div>' },
      { by: me, hoursAgo: 2, text: `<div>${atAna} nearly, see <b>below</b></div>` },
    ],
  });
  state.writes.length = 0;
});

test('a comment is sent as Markdown and comes back with the names in it', async () => {
  const res = await send('POST', '/comments', { content: ` @<${ana.id.toUpperCase()}> **done** ` });
  const { comment, mentions } = (await res.json()) as SavedTicketComment;
  expect(comment).toMatchObject({ author: { id: me.id }, mine: true, editable: true, edited: false });
  expect(comment.content).toBe(`@<${ana.id.toUpperCase()}> **done**`);
  expect(mentions).toEqual({ [ana.id]: 'Ana Torres' });
  expect(raw().at(-1)).toMatchObject({ format: 'markdown', text: comment.content });
  expect((await read()).comments.at(-1)).toEqual(comment);
});

test('the same comment is not written twice', async () => {
  const content = 'Only once';
  await Promise.all([send('POST', '/comments', { content }), send('POST', '/comments', { content })]);
  expect(raw()).toHaveLength(3);

  boards.state.loseAnswers = true;
  expect((await send('POST', '/comments', { content: 'Lost' })).status).toBe(503);
  boards.state.loseAnswers = false;
  expect((await send('POST', '/comments', { content: 'Lost' })).status).toBe(200);
  expect(raw().map((c) => c.text)).toEqual([expect.any(String), expect.any(String), content, 'Lost']);
  await send('POST', '/comments', { content });
  expect(raw()).toHaveLength(5);
});

test('an HTML comment stays HTML when it is edited, with its mention', async () => {
  const before = (await read()).comments[1];
  expect(before).toMatchObject({ mine: true, editable: true, edited: false });
  expect(before?.content).toBe(`@<${ana.id.toUpperCase()}> nearly, see **below**`);
  const content = `${before?.content}\nand <b>this</b>`;
  const res = await send('PATCH', `/comments/${before?.id}`, { content });
  expect((await res.json()) as SavedTicketComment).toMatchObject({ comment: { edited: true, mine: true } });
  expect(raw()[1]).toMatchObject({
    format: 'html',
    text: `<p>${atAna} nearly, see <strong>below</strong><br>\nand &#x3C;b>this&#x3C;/b></p>`,
  });
});

test('a Markdown comment stays Markdown when it is edited', async () => {
  const added = (await (await send('POST', '/comments', { content: 'One' })).json()) as SavedTicketComment;
  await send('PATCH', `/comments/${added.comment.id}`, { content: '*Two*' });
  expect(raw().at(-1)).toMatchObject({ format: 'markdown', text: '*Two*' });
});

test('an HTML comment that Markdown cannot hold is left alone', async () => {
  const text = '<div style="color:red">Stop</div>';
  boards.add({ id: TICKET, type: 'Bug', title: '', state: 'New', comments: [{ by: me, hoursAgo: 1, text }] });
  expect((await read()).comments[0]).toMatchObject({ mine: true, editable: false });
  expect((await send('PATCH', `/comments/${idBy('Sam')}`, { content: 'Go' })).status).toBe(409);
  expect(raw()[0]?.text).toBe(text);
});

test('only own comments can be changed', async () => {
  expect((await read()).comments[0]).toMatchObject({ mine: false, editable: false });
  const path = `/comments/${idBy('Ana')}`;
  expect((await send('PATCH', path, { content: 'Mine now' })).status).toBe(403);
  expect((await send('DELETE', path)).status).toBe(403);
  expect(state.writes).toEqual([]);
  expect((await send('DELETE', `/comments/${idBy('Sam')}`)).status).toBe(200);
  expect((await read()).comments.map((c) => c.author.name)).toEqual(['Ana Torres']);
  expect((await send('DELETE', '/comments/1')).status).toBe(404);
});

test('who may only read is not offered to write, and stays signed in when refused', async () => {
  boards.state.access = 'reader';
  await request('/api/refresh', { method: 'POST', headers: { cookie, origin: ORIGIN } });
  expect(await read()).toMatchObject({ canComment: false, comments: [{}, {}] });
  expect(await failure(await send('POST', '/comments', { content: 'No' }))).toEqual({
    status: 403,
    error: 'Azure DevOps refused this request',
  });
  boards.state.access = 'full';
  state.denied = new Set([EDIT_TICKETS]);
  forgetPermissions();
  await request('/api/refresh', { method: 'POST', headers: { cookie, origin: ORIGIN } });
  expect((await read()).canComment).toBe(false);
  expect((await request('/api/session', { headers: { cookie } })).status).toBe(200);
  expect(raw()).toHaveLength(2);
});

test('comments are only taken from the app itself, signed in, and with a text', async () => {
  const content = 'From elsewhere';
  expect((await send('POST', '/comments', { content }, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await send('POST', '/comments', { content }, { cookie: '' })).status).toBe(401);
  for (const body of [{}, { content: ' \n' }, { content: 4 }, null])
    expect((await send('POST', '/comments', body)).status).toBe(400);
  expect((await send('PATCH', '/comments/x', { content })).status).toBe(400);
  expect((await send('DELETE', '/comments/-1')).status).toBe(400);
  expect(state.writes).toEqual([]);
});

test('a picture is kept with the tickets and opens', async () => {
  const res = await request(
    `/api/tickets/${TICKET}/attachments?name=${encodeURIComponent('My shot (1).png')}`,
    {
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
      body: 'picture',
    },
  );
  const { url } = (await res.json()) as { url: string };
  expect(url).toEndWith('?fileName=My-shot-1-.png');
  const opened = await request(`/api/attachment?${new URLSearchParams({ url })}`, { headers: { cookie } });
  expect(opened.headers.get('content-type')).toBe('image/png');
  expect(await opened.text()).toBe('picture');
});

test.each([
  ['<div>a<br>- b</div><div><br></div><div>c &lt;b&gt; * x</div>', 'a\n\\- b\n\nc \\<b> \\* x'],
  ['<div>see https://example.com/a_b?x=1&amp;y=2.</div>', 'see <https://example.com/a_b?x=1&y=2>.'],
  ['<ul><li>a<ul><li>b</li></ul></li></ul>', '- a\n  - b'],
  ['<blockquote>q<br>r</blockquote><pre>a\nb</pre>', '> q\n> r\n\n```\na\nb\n```'],
])('%s can be edited as Markdown', (html, markdown) => {
  expect(htmlToMarkdown(html)).toBe(markdown);
  expect(survivesEditing(html)).toBe(true);
  expect(htmlToMarkdown(markdownToHtml(markdown, html))).toBe(markdown);
});

test.each([
  '<div><u>underlined</u></div>',
  '<p><span style="font-size:14pt">big</span></p>',
  '<div><img src="https://example.com/a.png" width="40"></div>',
  '<table><tr><td>no head</td></tr></table>',
  '<table><tr><th colspan="2">a</th></tr></table>',
  '<div><a href="#" data-vss-mention="version:1.0">@Ana</a></div>',
])('%s cannot', (html) => {
  expect(survivesEditing(html)).toBe(false);
});
