import { expect, test } from 'bun:test';
import { preprocessCSS, resolveConfig } from 'vite';
import { scaleCss } from '../scripts/scale-css';

const config = await resolveConfig(
  { configFile: false, logLevel: 'silent', css: { postcss: { plugins: [scaleCss] } } },
  'build',
);
const scaled = async (rule: string) => (await preprocessCSS(rule, 'styles.css', config)).code;

test('sizes follow the chosen size, and lines stay sharp', async () => {
  expect(await scaled('a { padding: 2px 8px -4px; border: 1px solid; font: 600 12px / 20px serif }')).toBe(
    'a { padding: 2px 0.5rem -0.25rem; border: 1px solid; font: 600 0.75rem / 1.25rem serif }',
  );
});

test('what is tapped keeps a height of its own', async () => {
  expect(await scaled('a { min-height: 44px }')).toBe(
    'a { min-height: max(min(44px, var(--fixed-tap)), 2.75rem) }',
  );
  expect(await scaled('a { width: 36px; height: 36px }')).toBe(
    'a { width: max(min(36px, var(--fixed-tap)), 2.25rem); height: max(min(36px, var(--fixed-tap)), 2.25rem) }',
  );
  expect(await scaled('a { width: 220px; height: 20px; top: -44px }')).toBe(
    'a { width: 13.75rem; height: 1.25rem; top: calc(-1 * max(min(44px, var(--fixed-tap)), 2.75rem)) }',
  );
});

test('fixed sizes, breakpoints and addresses are left alone', async () => {
  const rule =
    '@media (max-width: 760px) { a { --fixed-field: 16px; background: url("data:image/svg+xml,12px") } }';
  expect(await scaled(rule)).toBe(rule);
});
