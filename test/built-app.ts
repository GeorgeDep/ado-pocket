import { symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

const OUTSIDE = 'not a file of the web app';
const encoded = (path: string) => path.replaceAll('.', '%2e').replaceAll('/', '%2f');

export const PAGE = '<link rel="manifest" href="/manifest.webmanifest" /><div id="root"></div>';

/** Puts a small built web app in `dir`, with other files next to it and links to them inside. */
export async function writeBuiltApp(dir: string) {
  const outside = join(dirname(dir), 'outside.json');
  await Bun.write(outside, OUTSIDE);
  await Bun.write(join(dirname(dir), 'elsewhere/outside.json'), OUTSIDE);
  await Bun.write(join(dir, 'index.html'), PAGE);
  await Bun.write(join(dir, 'manifest.webmanifest'), JSON.stringify({ name: 'ADO Pocket', start_url: '/' }));
  await Bun.write(join(dir, 'icon.svg'), '<svg/>');
  await Bun.write(join(dir, 'assets/index-1.js'), 'first');
  symlinkSync(outside, join(dir, 'link.json'));
  symlinkSync(join(dirname(dir), 'elsewhere'), join(dir, 'linked'));

  const up = '../'.repeat(20);
  const pages = [
    '/../outside.json',
    '/%2e%2e/outside.json',
    '/%2e%2e%2foutside.json',
    '/%2E%2E%2Foutside.json',
    '/.%2e%2foutside.json',
    '/%2e.%2foutside.json',
    '/..%2foutside.json',
    '/%2e%2e%5coutside.json',
    '/..\\outside.json',
    '/%252e%252e%252foutside.json',
    '/%c0%ae%c0%ae%c0%afoutside.json',
    '/%u002e%u002e%u002foutside.json',
    '/assets%2f%2e%2e%2f%2e%2e%2foutside.json',
    '/icon.svg/%2e%2e%2f%2e%2e%2foutside.json',
    '/%2e%2e%2foutside.json?x=1',
    '/%2e%2e%2foutside.json%00.svg',
    `/${outside}`,
    `/${encodeURIComponent(outside)}`,
    `/${encoded(up + outside.slice(1))}`,
    '/link.json',
    '/linked/outside.json',
    '/icon.svg%00',
    '/%00',
    '/%',
    '/%2',
    '/%zz',
    '/%ff%fe',
    `/${'a'.repeat(5000)}`,
    '/prs/101',
    '/install',
    '/',
  ];
  const missing = ['/assets/%2e%2e%2f%2e%2e%2foutside.json', '/assets/%2e%2e%2ficon.svg', '/assets/%'];
  return { pages, missing };
}
