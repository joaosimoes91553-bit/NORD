// @ts-nocheck
/**
 * Windows Local ASIO4ALL & ASIO Driver Discovery + Optional PCM Streaming Bridge
 * Run alongside the app outside the browser sandbox (or from Electron/desktop launcher):
 *   node scripts/asio-bridge.mjs
 *
 * Scans Windows Registry HKLM\SOFTWARE\ASIO and HKLM\SOFTWARE\WOW6432Node\ASIO,
 * verifies installed COM InprocServer32 DLLs (including ASIO4ALL v2), and exposes
 * a localhost-only HTTP + WebSocket bridge (127.0.0.1:38440 / 127.0.0.1:38441).
 *
 * If the optional native PortAudio package `naudiodon` is installed on Windows,
 * live stereo Float32 PCM frames sent over ws://127.0.0.1:38441 are streamed
 * directly into the selected ASIO driver (e.g. ASIO4ALL v2). Otherwise the
 * frontend keeps WebAudio speaker output active while listing the ASIO drivers.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HOST = '127.0.0.1';
const HTTP_PORT = 38440;
const WS_PORT = 38441;

const ASIO_REG_ROOTS = [
  'HKLM\\SOFTWARE\\ASIO',
  'HKLM\\SOFTWARE\\WOW6432Node\\ASIO',
];

let cachedDevices = [];
let activeDeviceId = null;
let portAudioMod = null;
let activeAudioStream = null;
let activeSampleRate = 48000;
let scanInFlight = null;
let hasCompletedInitialScan = false;

async function tryLoadPortAudio() {
  if (portAudioMod !== null) return portAudioMod || null;
  try {
    const mod = await import('naudiodon');
    portAudioMod = mod.default || mod;
    return portAudioMod;
  } catch {
    portAudioMod = false;
    return null;
  }
}

function stopActiveStream() {
  if (activeAudioStream) {
    try {
      activeAudioStream.quit?.();
    } catch {
      // Ignore cleanup errors
    }
    activeAudioStream = null;
  }
}

async function openPortAudioAsioStream(driverName, sampleRate = 48000) {
  const pa = await tryLoadPortAudio();
  if (!pa || typeof pa.getDevices !== 'function' || typeof pa.AudioIO !== 'function') {
    return false;
  }
  const paDevices = pa.getDevices();
  const targetLower = String(driverName || '').toLowerCase();
  const match =
    paDevices.find(
      (d) =>
        d.maxOutputChannels >= 2 &&
        /asio/i.test(String(d.hostAPIName || '')) &&
        String(d.name || '').toLowerCase().includes(targetLower)
    ) ||
    paDevices.find(
      (d) => d.maxOutputChannels >= 2 && /asio4all/i.test(String(d.name || ''))
    ) ||
    paDevices.find(
      (d) => d.maxOutputChannels >= 2 && /asio/i.test(String(d.hostAPIName || ''))
    );

  if (!match) return false;

  stopActiveStream();
  try {
    const rate = sampleRate > 0 ? sampleRate : Math.round(match.defaultSampleRate || 48000);
    const ao = new pa.AudioIO({
      outOptions: {
        channelCount: 2,
        sampleFormat: pa.SampleFormatFloat32,
        sampleRate: rate,
        deviceId: match.id,
        closeOnError: false,
      },
    });
    ao.on('error', () => {});
    ao.start();
    activeAudioStream = ao;
    activeSampleRate = rate;
    return true;
  } catch {
    stopActiveStream();
    return false;
  }
}

async function queryReg(keyPath, valueName) {
  if (process.platform !== 'win32') return '';
  try {
    const args = valueName ? ['query', keyPath, '/v', valueName] : ['query', keyPath];
    const { stdout } = await execFileAsync('reg.exe', args, {
      windowsHide: true,
      timeout: 1500,
    });
    return stdout || '';
  } catch {
    return '';
  }
}

function parseRegValue(stdout, name) {
  const lines = stdout.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (name === '(Default)') {
      const m = trimmed.match(/^\(Default\)\s+REG_\w+\s+(.+)$/i);
      if (m) return m[1].trim();
    } else {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = trimmed.match(new RegExp(`^${escaped}\\s+REG_\\w+\\s+(.+)$`, 'i'));
      if (m) return m[1].trim();
    }
  }
  return '';
}

function expandEnvVars(str) {
  if (!str) return '';
  return str.replace(/%([^%]+)%/g, (_, key) => process.env[key] || `%${key}%`);
}

async function queryRegRecursive(keyPath) {
  if (process.platform !== 'win32') return '';
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', keyPath, '/s'], {
      windowsHide: true,
      timeout: 3000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout || '';
  } catch {
    return '';
  }
}

function parseAsioSubkeysFromRecursive(stdout, root) {
  const results = [];
  const rootPrefix = root.toLowerCase() + '\\';
  let current = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.toLowerCase().startsWith('hklm\\')) {
      if (line.toLowerCase().startsWith(rootPrefix)) {
        const rest = line.slice(root.length + 1);
        if (rest && !rest.includes('\\')) {
          current = { driverName: rest.trim(), clsid: '', description: '' };
          results.push(current);
          continue;
        }
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const clsidMatch = line.match(/^CLSID\s+REG_\w+\s+(.+)$/i);
    if (clsidMatch) {
      current.clsid = clsidMatch[1].trim();
      continue;
    }
    const descMatch = line.match(/^Description\s+REG_\w+\s+(.+)$/i);
    if (descMatch) {
      current.description = descMatch[1].trim();
    }
  }
  return results;
}

async function resolveClsidDllPath(clsid) {
  if (!clsid) return '';
  const clsidRoots = [
    `HKCR\\CLSID\\${clsid}\\InprocServer32`,
    `HKLM\\SOFTWARE\\Classes\\CLSID\\${clsid}\\InprocServer32`,
    `HKLM\\SOFTWARE\\Classes\\WOW6432Node\\CLSID\\${clsid}\\InprocServer32`,
  ];
  const outputs = await Promise.all(clsidRoots.map((cRoot) => queryReg(cRoot)));
  for (const cOut of outputs) {
    if (!cOut) continue;
    const rawDll = parseRegValue(cOut, '(Default)');
    if (rawDll) {
      const candidate = expandEnvVars(rawDll.replace(/^"(.*)"$/, '$1'));
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  // Return first non-empty path even if existence check failed
  for (const cOut of outputs) {
    if (!cOut) continue;
    const rawDll = parseRegValue(cOut, '(Default)');
    if (rawDll) return expandEnvVars(rawDll.replace(/^"(.*)"$/, '$1'));
  }
  return '';
}

async function runWindowsAsioScan() {
  if (process.platform !== 'win32') {
    hasCompletedInitialScan = true;
    return [];
  }

  const byKey = new Map();
  const rootOutputs = await Promise.all(
    ASIO_REG_ROOTS.map(async (root) => ({
      root,
      stdout: await queryRegRecursive(root),
    }))
  );

  const entries = [];
  for (const { root, stdout } of rootOutputs) {
    if (!stdout) continue;
    entries.push(...parseAsioSubkeysFromRecursive(stdout, root));
  }

  const resolvedEntries = await Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      dllPath: await resolveClsidDllPath(entry.clsid),
    }))
  );

  for (const entry of resolvedEntries) {
    const { driverName, dllPath } = entry;
    const description = entry.description || driverName;
    const isAsio4All = /asio4all/i.test(`${driverName} ${description} ${dllPath}`);
    const verified = dllPath ? fs.existsSync(dllPath) : false;
    const dedupeKey = driverName.toLowerCase();
    const prev = byKey.get(dedupeKey);

    if (!prev || (!prev.verified && verified)) {
      byKey.set(dedupeKey, {
        id: driverName,
        name: description,
        description: `${driverName}${dllPath ? ` (${path.basename(dllPath)})` : ''}`,
        driverType: 'ASIO',
        isAsio4All,
        dllPath: dllPath || undefined,
        verified,
        source: 'local-bridge',
      });
    }
  }

  // Fallback check for standard ASIO4ALL v2 installation directories on Windows
  const hasAsio4All = Array.from(byKey.values()).some((d) => d.isAsio4All);
  if (!hasAsio4All) {
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
    const candidates = [
      path.join(programFilesX86, 'ASIO4ALL v2', 'asio4all64.dll'),
      path.join(programFilesX86, 'ASIO4ALL v2', 'asio4all.dll'),
      path.join(programFiles, 'ASIO4ALL v2', 'asio4all64.dll'),
    ];
    const foundDll = candidates.find((p) => fs.existsSync(p));
    if (foundDll) {
      byKey.set('asio4all v2', {
        id: 'ASIO4ALL v2',
        name: 'ASIO4ALL v2',
        description: `ASIO4ALL v2 (${path.basename(foundDll)})`,
        driverType: 'ASIO',
        isAsio4All: true,
        dllPath: foundDll,
        verified: true,
        source: 'local-bridge',
      });
    }
  }

  const list = Array.from(byKey.values()).sort((a, b) => {
    if (a.isAsio4All !== b.isAsio4All) return a.isAsio4All ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  if (!activeDeviceId && list.length > 0) {
    const preferred = list.find((d) => d.isAsio4All && d.verified) || list[0];
    activeDeviceId = preferred.id;
  }

  cachedDevices = list;
  hasCompletedInitialScan = true;
  return list;
}

export async function detectWindowsAsioDrivers() {
  if (scanInFlight) return scanInFlight;
  scanInFlight = runWindowsAsioScan().finally(() => {
    scanInFlight = null;
  });
  return scanInFlight;
}

function isAllowedOrigin(origin) {
  if (!origin || origin === 'null') return true;
  return (
    origin.startsWith('http://localhost:') ||
    origin.startsWith('http://127.0.0.1:') ||
    origin.startsWith('tauri://') ||
    origin.startsWith('app://')
  );
}

function sendJson(res, status, payload, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin || '*';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 16384) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function openControlPanelFor(device) {
  if (process.platform !== 'win32' || !device) return false;
  const candidates = [];
  if (device.dllPath) {
    const dir = path.dirname(device.dllPath);
    candidates.push(path.join(dir, 'a4apanel64.exe'), path.join(dir, 'a4apanel.exe'));
  }
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  candidates.push(
    path.join(programFilesX86, 'ASIO4ALL v2', 'a4apanel64.exe'),
    path.join(programFilesX86, 'ASIO4ALL v2', 'a4apanel.exe')
  );
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) return false;
  execFile(exe, [], { windowsHide: false }, () => {});
  return true;
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (req.method === 'OPTIONS') {
    if (!isAllowedOrigin(origin)) {
      res.writeHead(403);
      res.end();
      return;
    }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (!isAllowedOrigin(origin)) {
    sendJson(res, 403, { error: 'Origin not allowed' }, '');
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${HOST}:${HTTP_PORT}`);

  if (req.method === 'GET' && reqUrl.pathname === '/asio/devices') {
    const devices = await detectWindowsAsioDrivers();
    const pa = await tryLoadPortAudio();
    sendJson(
      res,
      200,
      {
        platform: process.platform,
        devices,
        activeDeviceId,
        streamingAvailable: Boolean(pa),
        wsUrl: pa ? `ws://${HOST}:${WS_PORT}` : null,
      },
      origin
    );
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/asio/select') {
    try {
      const body = await readJsonBody(req);
      if (cachedDevices.length === 0) await detectWindowsAsioDrivers();
      const target = cachedDevices.find((d) => d.id === body.deviceId);
      if (!target) {
        sendJson(
          res,
          404,
          { ok: false, deviceId: String(body.deviceId || ''), message: 'Driver ASIO não encontrado.' },
          origin
        );
        return;
      }
      activeDeviceId = target.id;
      const requestedRate = Number(body.sampleRate) || 48000;
      const streamingActive = await openPortAudioAsioStream(target.name || target.id, requestedRate);
      sendJson(
        res,
        200,
        {
          ok: true,
          deviceId: target.id,
          deviceName: target.name,
          streamingActive,
          wsUrl: streamingActive ? `ws://${HOST}:${WS_PORT}` : undefined,
          sampleRate: streamingActive ? activeSampleRate : undefined,
        },
        origin
      );
    } catch {
      sendJson(res, 400, { ok: false, message: 'Requisição inválida.' }, origin);
    }
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/asio/control-panel') {
    try {
      const body = await readJsonBody(req);
      if (cachedDevices.length === 0) await detectWindowsAsioDrivers();
      const target =
        cachedDevices.find((d) => d.id === body.deviceId) ||
        cachedDevices.find((d) => d.isAsio4All) ||
        null;
      const ok = await openControlPanelFor(target);
      sendJson(res, 200, { ok }, origin);
    } catch {
      sendJson(res, 400, { ok: false }, origin);
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found' }, origin);
});

// Lightweight RFC-6455 binary WebSocket server for native PortAudio/ASIO PCM streaming
const wsServer = http.createServer();
wsServer.on('upgrade', (req, socket) => {
  const origin = req.headers.origin;
  const key = req.headers['sec-websocket-key'];
  if (!isAllowedOrigin(origin) || !key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        payloadLen = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskOffset = offset;
      if (masked) offset += 4;
      if (buf.length < offset + payloadLen) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      buf.copy(payload, 0, offset, offset + payloadLen);
      if (masked) {
        for (let i = 0; i < payloadLen; i++) {
          payload[i] ^= buf[maskOffset + (i & 3)];
        }
      }
      buf = buf.subarray(offset + payloadLen);

      if (opcode === 0x8) {
        socket.end();
        return;
      }
      if (opcode === 0x2 && activeAudioStream) {
        try {
          activeAudioStream.write(payload);
        } catch {
          // Ignore backpressure/write errors
        }
      }
    }
  });
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.log(`[ASIO Bridge] HTTP already listening on http://${HOST}:${HTTP_PORT}`);
    process.exit(0);
  }
});

wsServer.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    // Another bridge instance already owns the WebSocket port
  }
});

// Listen immediately so Electron/browser never hits ECONNREFUSED during cold Windows startup
server.listen(HTTP_PORT, HOST, () => {
  console.log(`[ASIO Bridge] HTTP ready on http://${HOST}:${HTTP_PORT}`);
});
wsServer.listen(WS_PORT, HOST);

Promise.all([detectWindowsAsioDrivers(), tryLoadPortAudio()]).then(([devices, pa]) => {
  console.log(
    `[ASIO Bridge] Scan complete (${devices.length} driver(s) found, PCM streaming: ${pa ? 'ENABLED via naudiodon' : 'registry-only, speakers remain on WebAudio WASAPI'}, initial=${hasCompletedInitialScan})`
  );
  for (const d of devices) {
    console.log(`  - ${d.name}${d.isAsio4All ? ' [ASIO4ALL]' : ''}${d.dllPath ? ` -> ${d.dllPath}` : ''}`);
  }
});
