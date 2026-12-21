import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // The Windows end-to-end test entry point (src/main/e2e-control.ts) is compiled in only when this is set.
    define: { __FKB_E2E__: JSON.stringify(process.env.FKB_E2E_BUILD === '1') },
    resolve: {
      alias: {
        '@shared': path.resolve(root, 'src/shared'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { formats: ['cjs'] },
      rollupOptions: {
        output: { entryFileNames: 'index.cjs' },
      },
    },
    resolve: {
      alias: {
        '@shared': path.resolve(root, 'src/shared'),
      },
    },
  },
  renderer: {
    root: path.resolve(root, 'src/renderer'),
    plugins: [
      react(),
      {
        // The strict CSP in index.html blocks Vite's HMR/react-refresh in dev; relax it for `serve` only.
        name: 'dev-relaxed-csp',
        apply: 'serve',
        transformIndexHtml: (html: string) =>
          html.replace(
            /<meta http-equiv="Content-Security-Policy"[^>]*>/,
            `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://localhost:*; base-uri 'none'; object-src 'none'; form-action 'none'" />`,
          ),
      },
    ],
    resolve: {
      alias: {
        '@shared': path.resolve(root, 'src/shared'),
      },
    },
  },
});
