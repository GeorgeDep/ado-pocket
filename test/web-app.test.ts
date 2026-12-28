import { afterAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { PAGE, writeBuiltApp } from './built-app';
import { root } from './env';
import { harness } from './harness';

const { request, close } = harness('web-app');
const { pages, missing } = await writeBuiltApp(join(root, 'dist'));
afterAll(close);

test('serves only the files of the web app, and the page for every other address', async () => {
  for (const address of pages) {
    const res = await request(address);
    expect([address, res.status, await res.text()]).toEqual([address, 200, PAGE]);
    expect(res.headers.get('cache-control')).toBe('no-cache');
  }
  for (const address of missing) {
    const res = await request(address);
    expect([address, res.status, await res.text()]).toEqual([address, 404, 'Not found']);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=UTF-8');
  }
});

test('keeps files with a hash in their name for good, and asks again for the others', async () => {
  const headers = async (address: string) => {
    const res = await request(address);
    return [res.status, res.headers.get('content-type')?.split(';')[0], res.headers.get('cache-control')];
  };
  expect(await headers('/assets/index-1.js')).toEqual([
    200,
    'text/javascript',
    'public, max-age=31536000, immutable',
  ]);
  expect(await headers('/icon.svg')).toEqual([200, 'image/svg+xml', 'no-cache']);
  expect(await headers('/manifest.webmanifest')).toEqual([200, 'application/manifest+json', 'no-cache']);
  expect(await headers('/index.html')).toEqual([200, 'text/html', 'no-cache']);
});
