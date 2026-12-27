import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { scaleCss } from './scripts/scale-css.ts';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  css: { postcss: { plugins: [scaleCss] } },
  build: { outDir: '../dist', emptyOutDir: true, target: 'safari17', chunkSizeWarningLimit: 1000 },
});
