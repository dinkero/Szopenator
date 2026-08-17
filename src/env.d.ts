/// <reference types="vite/client" />

import type { SzopenatorApi } from '../electron/preload';

declare global {
  interface Window {
    /**
     * Exposed by `electron/preload.ts` via contextBridge.
     * Undefined when the renderer runs outside Electron (plain `vite` / tests).
     */
    szopenator?: SzopenatorApi;
  }
}

export {};
