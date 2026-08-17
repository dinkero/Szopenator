import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Main and preload are emitted as CommonJS (`.cjs`).
  //
  // package.json is `type: module` for the renderer, which would otherwise make
  // electron-vite emit ESM here too. CJS is chosen deliberately: an ESM preload
  // forces `sandbox: false`, whereas a CJS preload can run sandboxed. Keeping
  // the preload sandboxed is worth more than ESM syntax in two small files.
  //
  // Note for anyone debugging a launch failure: VS Code's integrated terminal
  // exports ELECTRON_RUN_AS_NODE=1, which makes `electron .` start as plain
  // Node and `require('electron')` return a path string. Launch with
  // `env -u ELECTRON_RUN_AS_NODE`. `npm run dev` handles this itself.
  main: {
    build: {
      outDir: 'out/main',
      externalizeDeps: true,
      lib: { entry: resolve(__dirname, 'electron/main.ts'), formats: ['cjs'] },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      externalizeDeps: true,
      lib: { entry: resolve(__dirname, 'electron/preload.ts'), formats: ['cjs'] },
    },
  },
  renderer: {
    root: '.',
    plugins: [react()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
        '@core': resolve(__dirname, 'src/core'),
      },
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: resolve(__dirname, 'index.html'),
      },
    },
  },
});
