import { keepTapped } from '../src/tapped';

declare const self: ServiceWorkerGlobalScope;
declare const BUILD_FILES: string[];
declare const BUILD_ID: string;

const CACHE = `shell-${BUILD_ID}`;
const NAVIGATION_TIMEOUT_MS = 2500;

type Payload = { title: string; body: string; path: string; badge: number; tag?: string };

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(BUILD_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function page(request: Request): Promise<Response> {
  const cached = await caches.match('/');
  const live = fetch(request);
  if (!cached) return live;
  const timeout = new Promise<Response>((resolve) =>
    setTimeout(() => resolve(cached), NAVIGATION_TIMEOUT_MS),
  );
  return Promise.race([live.catch(() => cached), timeout]);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(page(e.request));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request)));
});

self.addEventListener('push', (e) => {
  if (!e.data) return;
  const { title, body, path, badge, tag } = e.data.json() as Payload;
  const nav = self.navigator as WorkerNavigator & { setAppBadge?: (n: number) => Promise<void> };
  // iOS opens `navigate` by itself, but often fires no notificationclick: https://bugs.webkit.org/show_bug.cgi?id=268797
  const options: NotificationOptions & { navigate: string } = {
    body,
    tag,
    icon: '/icon-192.png',
    data: { path },
    navigate: new URL(path, self.location.origin).href,
  };
  e.waitUntil(Promise.all([self.registration.showNotification(title, options), nav.setAppBadge?.(badge)]));
});

async function openTapped(path: string) {
  await keepTapped(path).catch(() => {});
  const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!open) return void (await self.clients.openWindow(path));
  await open.focus().catch(() => {});
  open.postMessage({ path });
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(openTapped((e.notification.data as { path: string }).path));
});
