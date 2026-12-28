import { generateVAPIDKeys, sendNotification } from 'web-push';
import type { SentAlert } from '../../shared/types';
import type { Alert } from '../alerts';
import type { Access, PushTarget } from './access';

const LASTS_S = 24 * 3600;

type Keys = { publicKey: string; privateKey: string };

export function createPush(access: Access, waiting: () => number) {
  let keys = access.get<Keys>('vapid');
  if (!keys) {
    keys = generateVAPIDKeys();
    access.set('vapid', keys);
  }
  const vapidDetails = { subject: 'mailto:push@example.com', ...keys };

  let sent: (SentAlert & { at: number })[] = [];

  async function deliver(target: PushTarget, payload: object) {
    try {
      await sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify(payload),
        { vapidDetails, TTL: LASTS_S, urgency: 'high', timeout: 15_000 },
      );
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) access.removePushTarget(target.endpoint);
      else console.error('push failed', status ?? (e as Error).message);
    }
  }

  return {
    publicKey: keys.publicKey,
    async send(alerts: Alert[]) {
      const badge = waiting();
      const at = Date.now();
      const tagged = alerts.map(({ about, ...alert }) => ({ ...alert, tag: `${about}:${alert.title}` }));
      sent = sent.filter((a) => at - a.at < LASTS_S * 1000);
      sent.push(...tagged.map(({ tag, title, path }) => ({ tag, title, path, at })));
      await Promise.all(
        access.pushTargets().flatMap((t) => tagged.map((alert) => deliver(t, { ...alert, badge }))),
      );
    },
    sentWithin(ms: number): SentAlert[] {
      const since = Date.now() - ms;
      const latest = new Map(sent.filter((a) => a.at >= since).map(({ at, ...alert }) => [alert.tag, alert]));
      return [...latest.values()];
    },
    confirm: (target: PushTarget) =>
      deliver(target, { title: 'Notifications are on', body: '', path: '/', badge: waiting() }),
  };
}
