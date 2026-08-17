import { contextBridge, ipcRenderer } from 'electron';

export interface RecordingIndexEntry {
  file: string;
  drillId: string;
  savedAt: string;
  bpm: number;
  composite: number;
  grade: string;
}

export interface AppInfo {
  version: string;
  platform: string;
  userDataPath: string;
}

/**
 * The only surface the renderer gets. `contextIsolation` is on and
 * `nodeIntegration` is off, so everything the app can touch on disk passes
 * through these named channels.
 */
const api = {
  storage: {
    readProfile: (): Promise<unknown> => ipcRenderer.invoke('storage:readProfile'),
    writeProfile: (profile: unknown): Promise<void> =>
      ipcRenderer.invoke('storage:writeProfile', profile),
  },
  archive: {
    saveRecording: (payload: {
      drillId: string;
      bpm: number;
      composite: number;
      grade: string;
      bytes: Uint8Array;
    }): Promise<RecordingIndexEntry> => ipcRenderer.invoke('archive:saveRecording', payload),
    readRecording: (file: string): Promise<Uint8Array | null> =>
      ipcRenderer.invoke('archive:readRecording', file),
    listRecordings: (): Promise<RecordingIndexEntry[]> =>
      ipcRenderer.invoke('archive:listRecordings'),
  },
  app: {
    info: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  },
} as const;

export type SzopenatorApi = typeof api;

contextBridge.exposeInMainWorld('szopenator', api);
