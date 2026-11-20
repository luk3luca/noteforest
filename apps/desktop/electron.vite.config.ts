import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import type { Plugin } from 'vite';

/**
 * The core workspace ships TypeScript with Node-style `.js` import specifiers.
 * Rollup does not map those to `.ts` on its own, so resolve them explicitly.
 */
function coreTsResolver(): Plugin {
  return {
    name: 'noteforest-core-ts-resolver',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined || !source.startsWith('.') || !source.endsWith('.js')) {
        return null;
      }
      const candidate = resolve(dirname(importer), source.replace(/\.js$/, '.ts'));
      return existsSync(candidate) ? candidate : null;
    },
  };
}

function devCspPlugin(): Plugin {
  return {
    name: 'noteforest-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        "connect-src 'self';",
        "connect-src 'self' ws://localhost:* http://localhost:*;",
      );
    },
  };
}

export default defineConfig({
  main: {
    plugins: [
      coreTsResolver(),
      externalizeDepsPlugin({
        exclude: [
          '@noteforest/core',
          '@noteforest/core/node',
          '@noteforest/pdf',
          '@noteforest/pdf/node',
        ],
        // pdfjs-dist is a runtime dependency of the app (M4c3 S2-3) used by the
        // Node-side produced-PDF inspector. Keep it external: bundling breaks
        // its worker/legacy module resolution; the packaged app ships it.
        include: ['pdfjs-dist'],
      }),
    ],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    base: './',
    plugins: [tailwindcss(), devCspPlugin()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
      },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          print: resolve(__dirname, 'src/renderer/print.html'),
        },
      },
    },
  },
});
