import type { Element, ElementContent, Root } from 'hast';
import type { Root as MarkdownRoot, PhrasingContent } from 'mdast';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { Person } from '../../shared/types';
import { shortName } from '../ado/map';

const BLOCKS = new Set([
  'div',
  'p',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
]);
const MARKS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'strike']);
const VERBATIM = new Set(['a', 'code', 'pre']);
const ADDRESS = /(\bhttps?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)])/;
const BR: Element = { type: 'element', tagName: 'br', properties: {}, children: [] };

/** These stand for the brackets of a mention, which Markdown would take for an HTML tag. */
const [OPEN, CLOSE] = ['\uE000', '\uE001'];
const unheld = (text: string) => text.replaceAll(OPEN, '@<').replaceAll(CLOSE, '>');
const GUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const HTML_MENTION = new RegExp(`^version:2\\.0,\\{?(${GUID})\\}?$`, 'i');

const mentionedBy = (node: Element) =>
  HTML_MENTION.exec(String(node.properties.dataVssMention ?? ''))?.[1]?.toUpperCase();
const labelOf = (node: Element) =>
  node.children
    .map((c) => (c.type === 'text' ? c.value : ''))
    .join('')
    .replace(/^@/, '');

const isElement = (node: ElementContent | Root['children'][number]): node is Element =>
  node.type === 'element';

function onOneLine(children: ElementContent[]): ElementContent[] {
  const lines: ElementContent[][] = [[]];
  const visit = (nodes: ElementContent[]) => {
    for (const node of nodes) {
      const block = isElement(node) && BLOCKS.has(node.tagName);
      if (isElement(node) && node.tagName === 'br') lines.push([]);
      else if (block) {
        lines.push(node.tagName === 'li' ? [{ type: 'text', value: '• ' }] : []);
        visit(node.children);
        lines.push([]);
      } else lines.at(-1)?.push(node);
    }
  };
  visit(children);
  const filled = lines.filter((line) => line.some((n) => n.type !== 'text' || n.value.trim()));
  return filled.flatMap((line, i) => (i > 0 ? [{ ...BR, properties: { inCell: true } }, ...line] : line));
}

function rowsOf(node: Element): Element[] {
  return node.children.filter(isElement).flatMap((n) => (n.tagName === 'tr' ? [n] : rowsOf(n)));
}

function tidyTable(table: Element) {
  const rows = rowsOf(table);
  const cells = rows.flatMap((row) => row.children.filter(isElement));
  if (!cells.some((c) => c.tagName === 'th'))
    for (const cell of rows[0]?.children.filter(isElement) ?? []) cell.tagName = 'th';
  for (const cell of cells) cell.children = onOneLine(cell.children);
}

/** Markdown has no way to write a bold space, so the spaces at either end move outside. */
function spacesOutside(mark: Element): ElementContent[] {
  const [first, last] = [mark.children[0], mark.children.at(-1)];
  const lead = first?.type === 'text' ? (/^\s+/.exec(first.value)?.[0] ?? '') : '';
  if (first?.type === 'text') first.value = first.value.slice(lead.length);
  const trail = last?.type === 'text' ? (/\s+$/.exec(last.value)?.[0] ?? '') : '';
  if (last?.type === 'text') last.value = last.value.slice(0, last.value.length - trail.length);
  const text = (value: string): ElementContent[] => (value ? [{ type: 'text', value }] : []);
  return [...text(lead), mark, ...text(trail)];
}

/** A browser shows no line for the last break of a block, and editors put one in every empty line. */
function withoutLastBreak(children: ElementContent[]): ElementContent[] {
  const last = children.at(-1);
  return last && isElement(last) && last.tagName === 'br' ? children.slice(0, -1) : children;
}

/** Written as text, an address would lose its link: Markdown escapes what would make it one. */
function linked(text: string): ElementContent[] {
  return text.split(ADDRESS).flatMap((part, i): ElementContent[] => {
    if (!part) return [];
    const value: ElementContent = { type: 'text', value: part };
    if (i % 2 === 0) return [value];
    return [{ type: 'element', tagName: 'a', properties: { href: part }, children: [value] }];
  });
}

function tidy(node: Root | Element) {
  if (!VERBATIM.has((node as Element).tagName))
    node.children = (node.children as ElementContent[]).flatMap((c) =>
      c.type === 'text' ? linked(c.value) : [c],
    );
  const children = node.children as ElementContent[];
  for (const child of children) {
    if (!isElement(child)) continue;
    tidy(child);
    if (BLOCKS.has(child.tagName)) child.children = withoutLastBreak(child.children);
  }
  if (isElement(node as Element) && (node as Element).tagName === 'table') tidyTable(node as Element);
  node.children = children.flatMap((child) =>
    isElement(child) && MARKS.has(child.tagName) ? spacesOutside(child) : [child],
  );
}

const reader = unified().use(rehypeParse, { fragment: true });
const converter = unified()
  .use(rehypeParse, { fragment: true })
  .use(() => (tree: Root) => tidy(tree))
  .use(rehypeRemark, {
    handlers: {
      a(state, node: Element) {
        const href = String(node.properties.href ?? '');
        const mention = mentionedBy(node);
        if (mention) return { type: 'text', value: `${OPEN}${mention}${CLOSE}` };
        const children = state.all(node) as never;
        if (href === '' || href === '#') return { type: 'strong', children };
        return { type: 'link', url: state.resolve(href), children };
      },
      br: (_state, node: Element) =>
        node.properties.inCell ? { type: 'html', value: '<br>' } : { type: 'break' },
    },
  })
  .use(remarkGfm)
  .use(remarkStringify, {
    bullet: '-',
    listItemIndent: 'one',
    rule: '-',
    handlers: {
      break: (_node, _parent, state) => (state.stack.includes('headingAtx') ? ' ' : '\n'),
    },
  });

/** Tickets hold HTML that others wrote. As Markdown it is cleaned by the same code as every comment. */
export const htmlToMarkdown = (html: string) => unheld(String(converter.processSync(html))).trim();

function elementsIn(node: Root | Element): Element[] {
  return (node.children as ElementContent[]).filter(isElement).flatMap((e) => [e, ...elementsIn(e)]);
}

const labelsIn = (html: string) =>
  elementsIn(reader.parse(html)).flatMap((e) => {
    const id = mentionedBy(e);
    return id ? [{ id, label: labelOf(e) }] : [];
  });

/** The people an HTML text mentions, by the names written in it. */
export const mentionedIn = (html: string): Person[] =>
  labelsIn(html).map(({ id, label }) => ({ id, name: shortName(label) }));

const MENTION = new RegExp(`@<(${GUID})>`, 'gi');
const HELD = new RegExp(`${OPEN}(${GUID})${CLOSE}|\\n`, 'gi');

function writtenOut(value: string, labels: Map<string, string>): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let at = 0;
  const keep = (until: number) => {
    if (until > at) out.push({ type: 'text', value: value.slice(at, until) });
  };
  for (const found of value.matchAll(HELD)) {
    keep(found.index);
    at = found.index + found[0].length;
    const id = found[1]?.toLowerCase();
    if (!id) {
      out.push({ type: 'break' });
      continue;
    }
    out.push({
      type: 'link',
      url: '#',
      data: { hProperties: { dataVssMention: `version:2.0,${id}` } },
      children: [{ type: 'text', value: `@${labels.get(id) ?? ''}` }],
    });
  }
  keep(value.length);
  return out;
}

type Parent = { children: PhrasingContent[] };
type Code = { type: string; value: string };

function writeOut(node: Parent, labels: Map<string, string>) {
  node.children = node.children.flatMap((child): PhrasingContent[] => {
    if (child.type === 'text') return writtenOut(child.value, labels);
    if (child.type === 'html')
      return [/^<br\s*\/?>$/i.test(child.value) ? { type: 'break' } : { type: 'text', value: child.value }];
    const code = child as Code;
    if (code.type === 'inlineCode' || code.type === 'code') code.value = unheld(code.value);
    if ('children' in child) writeOut(child as Parent, labels);
    return [child];
  });
}

/** `was` is the HTML the text replaces: who is mentioned in both keeps the name written there. */
export function markdownToHtml(markdown: string, was: string, people: Record<string, string> = {}): string {
  const labels = new Map(Object.entries(people));
  for (const { id, label } of labelsIn(was)) labels.set(id.toLowerCase(), label);
  const value = markdown.replace(MENTION, `${OPEN}$1${CLOSE}`);
  const writer = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(() => (tree: MarkdownRoot) => writeOut(tree as unknown as Parent, labels))
    .use(remarkRehype)
    .use(rehypeStringify);
  return String(writer.processSync(value));
}

const PLAIN = new Set([
  ...BLOCKS,
  ...['b', 'strong', 'i', 'em', 's', 'del', 'strike', 'a', 'br', 'span', 'code', 'hr', 'img'],
  ...['table', 'thead', 'tbody', 'tr', 'th', 'td'],
]);
const HELD_BY: Record<string, string[]> = {
  a: ['href', 'dataVssMention', 'target', 'rel'],
  img: ['src', 'alt'],
  ol: ['start'],
};
const LOOKS = /color|background|font|decoration|align|width|height|border|float/i;

function isPlain(node: Element): boolean {
  const { tagName, properties, children } = node;
  if (!PLAIN.has(tagName)) return false;
  if (tagName === 'a' && !mentionedBy(node) && /^#?$/.test(String(properties.href ?? ''))) return false;
  if (tagName === 'table' && rowsOf(node)[0]?.children.some((c) => isElement(c) && c.tagName !== 'th'))
    return false;
  const known = ['className', 'id', ...(HELD_BY[tagName] ?? [])];
  const plain = Object.entries(properties).every(
    ([name, value]) => known.includes(name) || (name === 'style' && !LOOKS.test(String(value))),
  );
  return plain && children.filter(isElement).every(isPlain);
}

/** Whether HTML can be edited as Markdown and written back without losing any of it. */
export function survivesEditing(html: string): boolean {
  const { children } = reader.parse(html);
  if (!children.filter(isElement).every(isPlain)) return false;
  const markdown = htmlToMarkdown(html);
  return htmlToMarkdown(markdownToHtml(markdown, html)) === markdown;
}
