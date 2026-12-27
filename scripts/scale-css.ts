import type { CSSOptions } from 'vite';

type Inline = Exclude<CSSOptions['postcss'], string | undefined>;
type Plugin = NonNullable<Inline['plugins']>[number];

const HAIRLINE = 2;
const SMALLEST_TARGET = 28;
const TARGET = /^(min-)?height$|^top$|^bottom$/;
const PIXELS = /url\((?:"[^"]*"|[^)]*)\)|(?<![\w.#-])(-?)(\d*\.?\d+)px\b/g;

const isSquare = (prop: string, value: string, siblings: Map<string, string>) =>
  prop === 'width' && (siblings.get('height') === value || siblings.get('min-height') === value);

/**
 * Turns the pixels of the stylesheets into `rem`, so that the size chosen in Settings scales them. Lines up to
 * 2px and properties named `--fixed-*` keep their size, and what is tapped stays at least `--fixed-tap` high.
 */
export const scaleCss: Plugin = {
  postcssPlugin: 'scale-css',
  Once(root) {
    root.walkRules((rule) => {
      const declared = rule.nodes.flatMap((n) => (n.type === 'decl' ? [n] : []));
      const siblings = new Map(declared.map((d) => [d.prop, d.value]));
      for (const decl of declared) {
        if (decl.prop.startsWith('--fixed-')) continue;
        const target = TARGET.test(decl.prop) || isSquare(decl.prop, decl.value, siblings);
        decl.value = decl.value.replace(PIXELS, (px: string, minus?: string, digits?: string) => {
          const size = Number(digits ?? 0);
          if (size <= HAIRLINE) return px;
          const rem = `${size / 16}rem`;
          if (!target || size < SMALLEST_TARGET) return minus + rem;
          const least = `max(min(${size}px, var(--fixed-tap)), ${rem})`;
          return minus ? `calc(-1 * ${least})` : least;
        });
      }
    });
  },
};
