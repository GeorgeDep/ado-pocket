import { join } from 'node:path';

/** Compares addresses with a fresh list of the files, because an update of the Mac app replaces their folder. */
async function fileAt(dir: string, pathname: string) {
  const names = await Array.fromAsync(new Bun.Glob('**/*').scan(dir)).catch(() => []);
  const name = names.find((n) => encodeURI(`/${n}`) === pathname);
  return name === undefined ? null : Bun.file(join(dir, name));
}

export async function serveWebApp(dir: string, pathname: string): Promise<Response> {
  const file = await fileAt(dir, pathname);
  const hashed = pathname.startsWith('/assets/');
  if (file) {
    return new Response(file, {
      headers: { 'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' },
    });
  }
  if (hashed) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
    });
  }
  return new Response(Bun.file(join(dir, 'index.html')), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}
