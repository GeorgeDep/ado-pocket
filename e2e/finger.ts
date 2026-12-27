import type { Locator, Page } from '@playwright/test';

export type Point = { x: number; y: number };

export async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  let at: Point = { x: 0, y: 0 };
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ ...p, id: 1 })) });
  return {
    async down(to: Point) {
      at = to;
      await send('touchStart', [at]);
    },
    async move(to: Partial<Point>, steps = 12) {
      const from = at;
      const end = { ...from, ...to };
      for (let i = 1; i <= steps; i++) {
        at = { x: from.x + ((end.x - from.x) * i) / steps, y: from.y + ((end.y - from.y) * i) / steps };
        await send('touchMove', [at]);
        await page.waitForTimeout(16);
      }
    },
    up: () => send('touchEnd', []),
  };
}

export const middle = async (el: Locator): Promise<Point> => {
  const box = await el.boundingBox();
  if (!box) throw new Error('Not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
