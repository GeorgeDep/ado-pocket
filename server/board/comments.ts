import type { SavedTicketComment, TicketComment } from '../../shared/types';
import { resolveMentions, whoAmI } from '../ado/api';
import { AdoError } from '../ado/client';
import { person } from '../ado/map';
import * as ado from './ado';
import { field } from './map';
import { htmlToMarkdown, markdownToHtml, mentionedIn, survivesEditing } from './text';

const REPEAT_MS = 10 * 60_000;

const isMarkdown = (c: ado.RawItemComment) => ado.formatOf(c) === 'markdown';

export function readComment(c: ado.RawItemComment, me: string): TicketComment {
  const text = c.text ?? '';
  const mine = c.createdBy.id === me;
  return {
    id: c.id,
    author: person(c.createdBy),
    content: isMarkdown(c) ? text : htmlToMarkdown(text),
    createdAt: c.createdDate,
    edited: c.modifiedDate !== undefined && c.modifiedDate !== c.createdDate,
    mine,
    editable: mine && (isMarkdown(c) || survivesEditing(text)),
  };
}

export const peopleIn = (comments: ado.RawItemComment[]) =>
  comments.flatMap((c) => [person(c.createdBy), ...(isMarkdown(c) ? [] : mentionedIn(c.text ?? ''))]);

async function ownerOf(id: number): Promise<string> {
  const [item] = await ado.items([id], ['System.TeamProject']);
  if (!item) throw new AdoError('This ticket no longer exists', 404);
  return field(item, 'System.TeamProject');
}

async function saved(raw: ado.RawItemComment, me: string): Promise<SavedTicketComment> {
  const comment = readComment(raw, me);
  return { comment, mentions: await resolveMentions([comment.content], peopleIn([raw])) };
}

async function own(id: number, commentId: number) {
  const [{ id: me }, owner] = await Promise.all([whoAmI(), ownerOf(id)]);
  const raw = await ado.comment(id, owner, commentId);
  if (raw.isDeleted) throw new AdoError('This comment no longer exists', 404);
  if (raw.createdBy.id !== me) throw new AdoError('Only your own comments can be changed', 403);
  return { me, owner, raw };
}

export function createComments() {
  const sending = new Map<string, Promise<SavedTicketComment>>();

  /** An answer can get lost after the comment was written, and then the same one is sent again. */
  async function add(id: number, text: string): Promise<SavedTicketComment> {
    const [{ id: me }, owner] = await Promise.all([whoAmI(), ownerOf(id)]);
    const last = await ado.lastComment(id, owner);
    const repeats =
      last !== undefined &&
      !last.isDeleted &&
      last.createdBy.id === me &&
      last.text?.trim() === text &&
      Date.now() - Date.parse(last.createdDate) < REPEAT_MS;
    return saved(repeats ? last : await ado.addComment(id, owner, text), me);
  }

  return {
    add(id: number, text: string) {
      const key = `${id} ${text}`;
      const known = sending.get(key);
      if (known) return known;
      const sent = add(id, text).finally(() => sending.delete(key));
      sending.set(key, sent);
      return sent;
    },
    async edit(id: number, commentId: number, text: string) {
      const { me, owner, raw } = await own(id, commentId);
      if (isMarkdown(raw)) return saved(await ado.editComment(id, owner, commentId, text, 'markdown'), me);
      const was = raw.text ?? '';
      if (!survivesEditing(was)) throw new AdoError('This comment can only be edited in Azure DevOps', 409);
      const html = markdownToHtml(text, was, await resolveMentions([text], []));
      return saved(await ado.editComment(id, owner, commentId, html, 'html'), me);
    },
    async remove(id: number, commentId: number) {
      const { owner } = await own(id, commentId);
      await ado.deleteComment(id, owner, commentId);
    },
    attach: async (id: number, name: string, data: ArrayBuffer) => ado.attach(await ownerOf(id), name, data),
  };
}
