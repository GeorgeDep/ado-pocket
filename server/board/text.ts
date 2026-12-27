import type { Element, ElementContent, Root } from 'hast';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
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
const BR: Element = { type: 'element', tagName: 'br', properties: {}, children: [] };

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

function tidy(node: Root | Element) {
  const children = node.children as ElementContent[];
  for (const child of children) if (isElement(child)) tidy(child);
  if (isElement(node as Element) && (node as Element).tagName === 'table') tidyTable(node as Element);
  node.children = children.flatMap((child) =>
    isElement(child) && MARKS.has(child.tagName) ? spacesOutside(child) : [child],
  );
}

const converter = unified()
  .use(rehypeParse, { fragment: true })
  .use(() => (tree: Root) => tidy(tree))
  .use(rehypeRemark, {
    handlers: {
      a(state, node: Element) {
        const href = String(node.properties.href ?? '');
        const mention = String(node.properties.dataVssMention ?? '').startsWith('version:2.0');
        const named = node.children[0];
        if (mention && named?.type === 'text') named.value = `@${shortName(named.value.replace(/^@/, ''))}`;
        const children = state.all(node) as never;
        if (href === '' || href === '#') return { type: 'strong', children };
        return { type: 'link', url: state.resolve(href), children };
      },
      br: (_state, node: Element) =>
        node.properties.inCell ? { type: 'html', value: '<br>' } : { type: 'break' },
    },
  })
  .use(remarkGfm)
  .use(remarkStringify, { bullet: '-', listItemIndent: 'one', rule: '-' });

/** Tickets hold HTML that others wrote. As Markdown it is cleaned by the same code as every comment. */
export const htmlToMarkdown = (html: string) => String(converter.processSync(html)).trim();
