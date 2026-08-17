import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, ipcMain } from 'electron';

const PROFILE_FILE = 'profile.json';
const RECORDINGS_DIR = 'recordings';
const RECORDING_INDEX = 'index.json';

function userDataPath(...segments: string[]): string {
  return join(app.getPath('userData'), ...segments);
}

/**
 * Atomic JSON write: serialise to a unique temp file in the same directory,
 * then rename over the target. A crash mid-write leaves the previous profile
 * intact rather than a truncated one — losing a practice streak to a torn
 * write would be unforgivable.
 */
async function writeFileAtomic(target: string, data: string | Uint8Array): Promise<void> {
  const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, data);
  await rename(temp, target);
}

async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

export interface RecordingIndexEntry {
  file: string;
  drillId: string;
  savedAt: string;
  bpm: number;
  composite: number;
  grade: string;
}

async function readProfile(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(userDataPath(PROFILE_FILE), 'utf8')) as unknown;
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

async function writeProfile(profile: unknown): Promise<void> {
  await ensureDir(app.getPath('userData'));
  await writeFileAtomic(userDataPath(PROFILE_FILE), JSON.stringify(profile, null, 2));
}

async function readRecordingIndex(): Promise<RecordingIndexEntry[]> {
  try {
    const raw = await readFile(userDataPath(RECORDINGS_DIR, RECORDING_INDEX), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RecordingIndexEntry[]) : [];
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
}

/**
 * Saves one attempt as a Standard MIDI File so it can be opened in FL Studio,
 * and appends it to a JSON index for the ghost-replay feature (Phase 2).
 */
async function saveRecording(payload: {
  drillId: string;
  bpm: number;
  composite: number;
  grade: string;
  bytes: Uint8Array;
}): Promise<RecordingIndexEntry> {
  const dir = userDataPath(RECORDINGS_DIR);
  await ensureDir(dir);

  const savedAt = new Date();
  const stamp = savedAt.toISOString().replace(/[:.]/g, '-');
  const safeDrill = payload.drillId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const file = `${stamp}-${safeDrill}.mid`;

  await writeFileAtomic(join(dir, file), payload.bytes);

  const entry: RecordingIndexEntry = {
    file,
    drillId: payload.drillId,
    savedAt: savedAt.toISOString(),
    bpm: payload.bpm,
    composite: payload.composite,
    grade: payload.grade,
  };

  const index = await readRecordingIndex();
  index.push(entry);
  await writeFileAtomic(join(dir, RECORDING_INDEX), JSON.stringify(index, null, 2));

  return entry;
}

async function readRecording(file: string): Promise<Uint8Array | null> {
  // Guard against path traversal from the renderer.
  if (file.includes('/') || file.includes('\\') || file.includes('..')) return null;
  try {
    return new Uint8Array(await readFile(userDataPath(RECORDINGS_DIR, file)));
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

async function listRecordingFiles(): Promise<string[]> {
  try {
    const entries = await readdir(userDataPath(RECORDINGS_DIR));
    return entries.filter((name) => name.endsWith('.mid'));
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
}

export function registerStorageIpc(): void {
  ipcMain.handle('storage:readProfile', () => readProfile());

  ipcMain.handle('storage:writeProfile', (_event, profile: unknown) => writeProfile(profile));

  ipcMain.handle(
    'archive:saveRecording',
    (
      _event,
      payload: {
        drillId: string;
        bpm: number;
        composite: number;
        grade: string;
        bytes: Uint8Array;
      }
    ) => saveRecording(payload)
  );

  ipcMain.handle('archive:readRecording', (_event, file: string) => readRecording(file));

  ipcMain.handle('archive:listRecordings', () => readRecordingIndex());

  ipcMain.handle('archive:listRecordingFiles', () => listRecordingFiles());

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    userDataPath: app.getPath('userData'),
  }));
}
