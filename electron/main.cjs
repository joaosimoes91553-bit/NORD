'use strict';

const { app, BrowserWindow, protocol, session, Menu, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createNativeMidiService } = require('./native-midi.cjs');

const APP_SCHEME = 'app';
const APP_HOST = 'nordstage4';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const DIST_DIR = path.resolve(__dirname, '..', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wasm': 'application/wasm',
};

// Enable immediate audio playback and stable local storage on a secure custom scheme
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow = null;
let asioBridgeProc = null;
let nativeMidiService = null;

function resolveAsioBridgePath() {
  if (app.isPackaged) {
    const unpacked = path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'scripts',
      'asio-bridge.mjs'
    );
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.resolve(__dirname, '..', 'scripts', 'asio-bridge.mjs');
}

let asioBridgeReady = false;

function startAsioBridge() {
  if (process.platform !== 'win32') return;
  if (asioBridgeProc) {
    if (asioBridgeReady && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('asio-bridge:ready');
    }
    return;
  }
  const scriptPath = resolveAsioBridgePath();
  if (!fs.existsSync(scriptPath)) return;

  try {
    asioBridgeReady = false;
    asioBridgeProc = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const notifyReady = () => {
      if (asioBridgeReady) return;
      asioBridgeReady = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('asio-bridge:ready');
      }
    };
    asioBridgeProc.stdout?.on('data', (chunk) => {
      const text = String(chunk || '');
      if (text.includes('[ASIO Bridge] HTTP') || text.includes('[ASIO Bridge] Scan complete')) {
        notifyReady();
      }
    });
    asioBridgeProc.stderr?.on('data', () => {
      // Drain stderr so child process pipe never blocks on Windows
    });
    asioBridgeProc.on('error', () => {
      asioBridgeReady = false;
      asioBridgeProc = null;
    });
    asioBridgeProc.on('exit', () => {
      asioBridgeReady = false;
      asioBridgeProc = null;
    });
  } catch {
    asioBridgeReady = false;
    asioBridgeProc = null;
  }
}

function stopAsioBridge() {
  if (!asioBridgeProc) return;
  try {
    asioBridgeProc.kill();
  } catch {
    // Ignore cleanup errors
  }
  asioBridgeProc = null;
}

function isAllowedPermission(permission, requestingUrl) {
  if (requestingUrl && !requestingUrl.startsWith(APP_ORIGIN)) {
    return false;
  }
  return (
    permission === 'midi' ||
    permission === 'midiSysex' ||
    permission === 'media' ||
    permission === 'speaker-selection' ||
    permission === 'fullscreen'
  );
}

function resolveStaticFile(requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (parsed.hostname !== APP_HOST) return null;

  let relPath = decodeURIComponent(parsed.pathname || '/');
  if (relPath === '/' || relPath === '') relPath = '/index.html';

  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = path.join(DIST_DIR, normalized);

  if (!candidate.startsWith(DIST_DIR)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }

  // SPA fallback for routes without file extension
  if (!path.extname(normalized)) {
    const fallback = path.join(DIST_DIR, 'index.html');
    if (fs.existsSync(fallback)) return fallback;
  }
  return null;
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    const filePath = resolveStaticFile(request.url);
    if (!filePath) {
      return new Response('Not Found', { status: 404 });
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.promises.readFile(filePath);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      },
    });
  });
}

function createWindow() {
  const windowIconPath = path.join(DIST_DIR, 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 820,
    minWidth: 1024,
    minHeight: 600,
    title: 'EN Stage IV',
    ...(fs.existsSync(windowIconPath) ? { icon: windowIconPath } : {}),
    backgroundColor: '#0D0F13',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    nativeMidiService?.refreshPorts();
    if (asioBridgeReady && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('asio-bridge:ready');
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(APP_ORIGIN)) {
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { role: 'appMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ])
      );
    } else {
      Menu.setApplicationMenu(null);
    }

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const url = details?.requestingUrl || webContents.getURL();
      callback(isAllowedPermission(permission, url));
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      const url = requestingOrigin || webContents?.getURL() || '';
      return isAllowedPermission(permission, url);
    });

    registerAppProtocol();
    startAsioBridge();

    nativeMidiService = createNativeMidiService({
      onMessage: (deviceName, data) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('native-midi:message', { deviceName, data });
        }
      },
      onPortsChanged: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('native-midi:ports', status);
        }
      },
    });

    ipcMain.handle('native-midi:status', () => {
      return nativeMidiService
        ? nativeMidiService.getStatus()
        : { available: false, backend: 'unavailable', inputs: [], outputs: [] };
    });

    ipcMain.handle('native-midi:refresh', () => {
      return nativeMidiService
        ? nativeMidiService.refreshPorts()
        : { available: false, backend: 'unavailable', inputs: [], outputs: [] };
    });

    ipcMain.on('native-midi:send', (_event, payload) => {
      if (!nativeMidiService || !payload) return;
      nativeMidiService.sendOutput(payload.portName, payload.bytes);
    });

    ipcMain.handle('asio-bridge:ensure', () => {
      startAsioBridge();
      return { started: Boolean(asioBridgeProc), ready: asioBridgeReady };
    });

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('before-quit', () => {
    nativeMidiService?.dispose();
    nativeMidiService = null;
    stopAsioBridge();
  });

  app.on('window-all-closed', () => {
    nativeMidiService?.dispose();
    nativeMidiService = null;
    stopAsioBridge();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
