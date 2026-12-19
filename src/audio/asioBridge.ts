export interface NativeAsioDevice {
  id: string;
  name: string;
  description?: string;
  driverType: 'ASIO';
  isAsio4All: boolean;
  dllPath?: string;
  verified: boolean;
  channelsOut?: number;
  sampleRates?: number[];
  source: 'native-bridge' | 'electron' | 'tauri' | 'webview2' | 'local-bridge';
}

export interface NativeAsioDiscoveryResult {
  isDesktopOrLocal: boolean;
  bridgeAvailable: boolean;
  bridgeSource: NativeAsioDevice['source'] | null;
  devices: NativeAsioDevice[];
  activeDeviceId: string | null;
  streamingAvailable: boolean;
}

export interface NativeAsioSelectionResult {
  ok: boolean;
  deviceId: string;
  deviceName?: string;
  streamingActive?: boolean;
  wsUrl?: string;
  sampleRate?: number;
  message?: string;
}

interface NdNativeAudioHost {
  listAsioDevices?: () => Promise<NativeAsioDevice[]> | NativeAsioDevice[];
  selectAsioDevice?: (
    deviceId: string,
    opts?: { sampleRate?: number; latencyMode?: string }
  ) => Promise<NativeAsioSelectionResult> | NativeAsioSelectionResult;
  openAsioControlPanel?: (deviceId: string) => Promise<void> | void;
  onDevicesChanged?: (cb: () => void) => (() => void) | void;
}

interface TauriGlobal {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface DesktopWindow extends Window {
  ndNativeAudio?: NdNativeAudioHost;
  electronAPI?: NdNativeAudioHost & {
    audio?: NdNativeAudioHost;
    asioBridge?: {
      ensure?: () => Promise<{ started?: boolean; ready?: boolean }>;
      onReady?: (cb: () => void) => () => void;
    };
  };
  __TAURI__?: TauriGlobal;
  __TAURI_INTERNALS__?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  chrome?: {
    webview?: {
      hostObjects?: {
        ndAudio?: NdNativeAudioHost;
      };
    };
  };
  process?: {
    versions?: {
      electron?: string;
    };
  };
}

const LOCAL_BRIDGE_HTTP = 'http://127.0.0.1:38440';

export function makeAsioSinkId(nativeId: string): string {
  return nativeId.startsWith('asio:') ? nativeId : `asio:${nativeId}`;
}

export function stripAsioSinkPrefix(deviceId: string): string {
  return deviceId.startsWith('asio:') ? deviceId.slice(5) : deviceId;
}

export function isAsioSinkId(deviceId: string): boolean {
  return deviceId.startsWith('asio:');
}

export function isDesktopOrLocalRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as DesktopWindow;
  if (
    w.ndNativeAudio ||
    w.electronAPI ||
    w.__TAURI__ ||
    w.__TAURI_INTERNALS__ ||
    w.chrome?.webview?.hostObjects?.ndAudio ||
    w.process?.versions?.electron
  ) {
    return true;
  }
  const proto = window.location?.protocol ?? '';
  if (proto === 'file:' || proto === 'tauri:' || proto === 'app:' || proto === 'capacitor:') {
    return true;
  }
  const host = window.location?.hostname ?? '';
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function hasEmbeddedNativeHost(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as DesktopWindow;
  return Boolean(
    w.ndNativeAudio ||
      w.electronAPI ||
      w.__TAURI__ ||
      w.__TAURI_INTERNALS__ ||
      w.chrome?.webview?.hostObjects?.ndAudio ||
      w.process?.versions?.electron
  );
}

function getEmbeddedHostBridge(): {
  source: NativeAsioDevice['source'];
  host: NdNativeAudioHost;
} | null {
  if (typeof window === 'undefined') return null;
  const w = window as DesktopWindow;
  if (w.ndNativeAudio) {
    return { source: 'native-bridge', host: w.ndNativeAudio };
  }
  if (w.electronAPI?.audio) {
    return { source: 'electron', host: w.electronAPI.audio };
  }
  if (w.electronAPI?.listAsioDevices) {
    return { source: 'electron', host: w.electronAPI };
  }
  if (w.chrome?.webview?.hostObjects?.ndAudio) {
    return { source: 'webview2', host: w.chrome.webview.hostObjects.ndAudio };
  }
  return null;
}

function getTauriInvoke():
  | (<T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>)
  | null {
  if (typeof window === 'undefined') return null;
  const w = window as DesktopWindow;
  return (
    w.__TAURI__?.core?.invoke ??
    w.__TAURI__?.invoke ??
    w.__TAURI_INTERNALS__?.invoke ??
    null
  );
}

function normalizeNativeDevices(
  rawList: unknown,
  fallbackSource: NativeAsioDevice['source']
): NativeAsioDevice[] {
  if (!Array.isArray(rawList)) return [];
  const out: NativeAsioDevice[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<NativeAsioDevice> & { label?: string; deviceId?: string };
    const id = String(rec.id ?? rec.deviceId ?? rec.name ?? '').trim();
    const name = String(rec.name ?? rec.label ?? id).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const lower = `${id} ${name} ${rec.description ?? ''}`.toLowerCase();
    out.push({
      id,
      name,
      description: rec.description,
      driverType: 'ASIO',
      isAsio4All: Boolean(rec.isAsio4All) || /asio4all/i.test(lower),
      dllPath: rec.dllPath,
      verified: rec.verified !== false,
      channelsOut: typeof rec.channelsOut === 'number' ? rec.channelsOut : undefined,
      sampleRates: Array.isArray(rec.sampleRates) ? rec.sampleRates : undefined,
      source: rec.source ?? fallbackSource,
    });
  }
  return out.sort((a, b) => {
    if (a.isAsio4All !== b.isAsio4All) return a.isAsio4All ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function pickPreferredAsioDevice(devices: NativeAsioDevice[]): NativeAsioDevice | null {
  if (devices.length === 0) return null;
  return (
    devices.find((d) => d.isAsio4All && d.verified) ??
    devices.find((d) => d.isAsio4All) ??
    devices.find((d) => d.verified) ??
    devices[0] ??
    null
  );
}

async function fetchLocalBridgeJson<T>(path: string, init?: RequestInit): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 2500) : null;
  try {
    const res = await fetch(`${LOCAL_BRIDGE_HTTP}${path}`, {
      ...init,
      signal: ctrl?.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

export async function discoverNativeAsioDevices(): Promise<NativeAsioDiscoveryResult> {
  const isDesktopOrLocal = isDesktopOrLocalRuntime();
  if (!isDesktopOrLocal) {
    return {
      isDesktopOrLocal: false,
      bridgeAvailable: false,
      bridgeSource: null,
      devices: [],
      activeDeviceId: null,
      streamingAvailable: false,
    };
  }

  // 1. Embedded Electron / WebView2 / generic native desktop host
  const embedded = getEmbeddedHostBridge();
  if (embedded?.host.listAsioDevices) {
    try {
      const raw = await embedded.host.listAsioDevices();
      const devices = normalizeNativeDevices(raw, embedded.source);
      return {
        isDesktopOrLocal: true,
        bridgeAvailable: true,
        bridgeSource: embedded.source,
        devices,
        activeDeviceId: pickPreferredAsioDevice(devices)?.id ?? null,
        streamingAvailable: typeof embedded.host.selectAsioDevice === 'function',
      };
    } catch {
      // Fall through to other native adapters
    }
  }

  // 2. Tauri Rust host
  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    try {
      const raw = await tauriInvoke<unknown>('list_asio_devices');
      const devices = normalizeNativeDevices(raw, 'tauri');
      return {
        isDesktopOrLocal: true,
        bridgeAvailable: true,
        bridgeSource: 'tauri',
        devices,
        activeDeviceId: pickPreferredAsioDevice(devices)?.id ?? null,
        streamingAvailable: true,
      };
    } catch {
      // Fall through to local bridge
    }
  }

  // 3. Local Windows ASIO Bridge script (http://127.0.0.1:38440)
  // Only probed on localhost / file:// / desktop shell so remote HTTPS apps never hit localhost
  if (
    hasEmbeddedNativeHost() ||
    window.location.protocol === 'file:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  ) {
    const data = await fetchLocalBridgeJson<{
      devices?: unknown;
      activeDeviceId?: string | null;
      streamingAvailable?: boolean;
    }>('/asio/devices');
    if (data) {
      const devices = normalizeNativeDevices(data.devices, 'local-bridge');
      return {
        isDesktopOrLocal: true,
        bridgeAvailable: true,
        bridgeSource: 'local-bridge',
        devices,
        activeDeviceId: data.activeDeviceId ?? pickPreferredAsioDevice(devices)?.id ?? null,
        streamingAvailable: Boolean(data.streamingAvailable),
      };
    }
  }

  return {
    isDesktopOrLocal: true,
    bridgeAvailable: false,
    bridgeSource: null,
    devices: [],
    activeDeviceId: null,
    streamingAvailable: false,
  };
}

export async function selectNativeAsioDevice(
  deviceId: string,
  opts?: { sampleRate?: number; latencyMode?: string }
): Promise<NativeAsioSelectionResult> {
  const cleanId = stripAsioSinkPrefix(deviceId);
  const embedded = getEmbeddedHostBridge();
  if (embedded?.host.selectAsioDevice) {
    try {
      return await embedded.host.selectAsioDevice(cleanId, opts);
    } catch {
      return { ok: false, deviceId: cleanId, message: 'Falha ao selecionar dispositivo ASIO no host nativo.' };
    }
  }

  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    try {
      return await tauriInvoke<NativeAsioSelectionResult>('select_asio_device', {
        deviceId: cleanId,
        sampleRate: opts?.sampleRate ?? 0,
        latencyMode: opts?.latencyMode ?? 'interactive',
      });
    } catch {
      return { ok: false, deviceId: cleanId, message: 'Falha ao selecionar dispositivo ASIO via Tauri.' };
    }
  }

  if (isDesktopOrLocalRuntime()) {
    const res = await fetchLocalBridgeJson<NativeAsioSelectionResult>('/asio/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: cleanId,
        sampleRate: opts?.sampleRate ?? 0,
        latencyMode: opts?.latencyMode ?? 'interactive',
      }),
    });
    if (res) return res;
  }

  return { ok: false, deviceId: cleanId, message: 'Host nativo ASIO não detectado.' };
}

export async function openNativeAsioControlPanel(deviceId: string): Promise<boolean> {
  const cleanId = stripAsioSinkPrefix(deviceId);
  const embedded = getEmbeddedHostBridge();
  if (embedded?.host.openAsioControlPanel) {
    try {
      await embedded.host.openAsioControlPanel(cleanId);
      return true;
    } catch {
      return false;
    }
  }

  const tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    try {
      await tauriInvoke('open_asio_control_panel', { deviceId: cleanId });
      return true;
    } catch {
      return false;
    }
  }

  if (isDesktopOrLocalRuntime()) {
    const res = await fetchLocalBridgeJson<{ ok?: boolean }>('/asio/control-panel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: cleanId }),
    });
    return Boolean(res?.ok);
  }

  return false;
}

export async function ensureLocalAsioBridge(): Promise<void> {
  if (typeof window === 'undefined') return;
  const w = window as DesktopWindow;
  if (!w.electronAPI?.asioBridge?.ensure) return;
  try {
    await w.electronAPI.asioBridge.ensure();
  } catch {
    // Ignore IPC errors outside desktop Electron runtime
  }
}

export function subscribeAsioBridgeReady(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const w = window as DesktopWindow;
  const unsub = w.electronAPI?.asioBridge?.onReady?.(cb);
  return () => {
    if (typeof unsub === 'function') unsub();
  };
}

export function subscribeNativeAsioDeviceChanges(cb: () => void): () => void {
  const embedded = getEmbeddedHostBridge();
  const unsub = embedded?.host.onDevicesChanged?.(cb);
  return () => {
    if (typeof unsub === 'function') unsub();
  };
}
