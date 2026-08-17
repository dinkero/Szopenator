import { join } from 'node:path';
import { app, BrowserWindow, session, shell } from 'electron';
import { registerStorageIpc } from './storage';

const isDev = !app.isPackaged;

/**
 * Permissions the renderer is allowed to request.
 *
 * Web MIDI is the entire point of the app, so `midi` is auto-allowed.
 * `midiSysex` stays denied: the P-145 is class-compliant and needs only
 * Note On/Off plus CC64, so we request access without SysEx (plan §3.1).
 * Everything else is denied by default. Microphone access arrives in Phase 3
 * (sing-back) and must be added deliberately when it does.
 */
const ALLOWED_PERMISSIONS = new Set(['midi']);

function configureSecurity(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    ALLOWED_PERMISSIONS.has(permission)
  );
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#05060f',
    autoHideMenuBar: true,
    title: 'Szopenator',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  // External links open in the real browser, never in an Electron window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return window;
}

void app.whenReady().then(() => {
  configureSecurity();
  registerStorageIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
