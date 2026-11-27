import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { OFFLINE_LANGUAGES } from './build/offline-languages';
import { readOnlyStubsPlugin } from './build/read-only-stubs-plugin';

function offlineCatalogs(): Plugin {
  const catalog = '\0offline-shiki-languages';
  const worker = '\0offline-guide-worker';
  const diagram = '\0offline-guide-diagram';
  return {
    name: 'offline-guide-catalogs',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === 'shiki/langs') return catalog;
      if (id.startsWith('@pierre/diffs/worker/worker.js?worker&')) return worker;
      if (id === './OverviewDiagram' && importer?.endsWith('/viewer/main.tsx')) return diagram;
    },
    async load(id) {
      if (id === worker || id === diagram) return 'export default null;';
      if (id === catalog) {
        // Resolve through Pierre so this also works with Bun's isolated linker.
        const diffs = await this.resolve('@pierre/diffs', path.resolve(__dirname, 'viewer/main.tsx'));
        if (!diffs) this.error('Cannot resolve Pierre diffs for the offline viewer');
        const loaders = await Promise.all(OFFLINE_LANGUAGES.map(async (lang) => {
          const grammar = await this.resolve(`shiki/langs/${lang}.mjs`, diffs.id);
          if (!grammar) this.error(`Cannot resolve Shiki grammar: ${lang}`);
          return `${lang}: () => import(${JSON.stringify(grammar.id)})`;
        }));
        return `export const bundledLanguages = { ${loaders.join(', ')} };`;
      }
    },
  };
}

const fromRepo = (name: string) => path.resolve(__dirname, '../../build', name);
const emptyCss = path.resolve(__dirname, 'viewer/stubs/empty.css');

export default defineConfig({
  root: __dirname,
  base: './',
  publicDir: false,
  define: { __ASIS_OFFLINE_VIEWER__: 'true' },
  plugins: [offlineCatalogs(), readOnlyStubsPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      'shiki/wasm': fromRepo('shiki-wasm-stub.ts'),
      '@pierre/highlights/themes/loader': fromRepo('pierre-highlights-stub.ts'),
      '@pierre/highlights': fromRepo('pierre-highlights-stub.ts'),
      '@pierre/patches': fromRepo('pierre-patches-stub.ts'),
      '@fontsource-variable/inter': emptyCss,
      '@fontsource-variable/geist-mono': emptyCss,
      'katex/dist/katex.min.css': emptyCss,
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist/offline',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'viewer/offline.ts'),
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'viewer.js',
        assetFileNames: '[name][extname]',
      },
    },
  },
});
