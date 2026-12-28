import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { scaleCss } from './scripts/scale-css.ts';

const themeBeforeFirstFrame: Plugin = {
  name: 'theme-before-first-frame',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => html.replace('<script type="module"', '$& blocking="render"'),
  },
};

export default defineConfig({
  root: 'client',
  plugins: [react(), themeBeforeFirstFrame],
  css: { postcss: { plugins: [scaleCss] } },
  build: { outDir: '../dist', emptyOutDir: true, target: 'safari17', chunkSizeWarningLimit: 1000 },
});
