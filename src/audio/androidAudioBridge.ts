export interface NativeAndroidAudioDevice {
  id: number;
  name: string;
  type: number;
  typeLabel: string;
  isUsb: boolean;
  isWired: boolean;
  isBluetooth: boolean;
  sampleRates: number[];
  channelCounts: number[];
}

export interface NativeAndroidHardwareInfo {
  nativeSampleRate: number;
  framesPerBuffer: number;
  lowLatency: boolean;
  proAudio: boolean;
  streamActive: boolean;
  streamSampleRate: number;
  streamBufferFrames: number;
  streamDeviceId: number | null;
}

export interface NativeAndroidRoutingStatus {
  ok: boolean;
  activeDeviceId: number | null;
  activeDeviceName: string | null;
  isUsb: boolean;
  mode: number;
  hardwareInfo?: NativeAndroidHardwareInfo | null;
}

export interface NativeDirectUsbStreamResult {
  ok: boolean;
  wsUrl?: string;
  sampleRate?: number;
  bufferFrames?: number;
  estimatedLatencyMs?: number;
  deviceId?: number;
  deviceName?: string;
  isUsb?: boolean;
  lowLatency?: boolean;
  proAudio?: boolean;
  message?: string;
}

export interface NativeAndroidMidiStatus {
  available: boolean;
  backend: string;
  inputs: string[];
  outputs: string[];
  usbMidiCount: number;
}

interface PluginListenerHandle {
  remove: () => Promise<void> | void;
}

interface NativeAudioRouterPlugin {
  getOutputDevices: () => Promise<{
    devices: NativeAndroidAudioDevice[];
    activeUsb?: NativeAndroidAudioDevice | null;
    hardwareInfo?: NativeAndroidHardwareInfo | null;
  }>;
  getHardwareInfo?: () => Promise<NativeAndroidHardwareInfo>;
  ensureMediaRouting: (options?: { deviceId?: number }) => Promise<NativeAndroidRoutingStatus>;
  startDirectUsbStream?: (options?: {
    deviceId?: number;
    sampleRate?: number;
    bufferFrames?: number;
  }) => Promise<NativeDirectUsbStreamResult>;
  stopDirectUsbStream?: () => Promise<{ ok: boolean }>;
  addListener?: (
    eventName: string,
    listenerFunc: (payload: {
      devices?: NativeAndroidAudioDevice[];
      activeUsb?: NativeAndroidAudioDevice | null;
      hardwareInfo?: NativeAndroidHardwareInfo | null;
    }) => void
  ) => Promise<PluginListenerHandle> | PluginListenerHandle;
}

interface NativeUsbMidiPlugin {
  getStatus: () => Promise<NativeAndroidMidiStatus>;
  refreshPorts: () => Promise<NativeAndroidMidiStatus>;
  sendOutput: (options: { deviceName: string; data: number[] }) => Promise<{ ok: boolean }>;
  addListener?: (
    eventName: string,
    listenerFunc: (payload: unknown) => void
  ) => Promise<PluginListenerHandle> | PluginListenerHandle;
}

export function isAndroidRuntime(): boolean {
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) {
    return true;
  }
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() === 'android';
}

export function makeAndroidSinkId(id: number): string {
  return `android-audio:${id}`;
}

export function isAndroidSinkId(sinkId?: string | null): boolean {
  return Boolean(sinkId && sinkId.startsWith('android-audio:'));
}

export function parseAndroidSinkDeviceId(sinkId?: string | null): number | undefined {
  if (!isAndroidSinkId(sinkId)) return undefined;
  const parsed = Number(sinkId!.slice('android-audio:'.length));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getRouterPlugin(): NativeAudioRouterPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (
    window as unknown as {
      Capacitor?: { Plugins?: { NativeAudioRouter?: NativeAudioRouterPlugin } };
    }
  ).Capacitor;
  return cap?.Plugins?.NativeAudioRouter ?? null;
}

function getUsbMidiPlugin(): NativeUsbMidiPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (
    window as unknown as {
      Capacitor?: { Plugins?: { NativeUsbMidi?: NativeUsbMidiPlugin } };
    }
  ).Capacitor;
  return cap?.Plugins?.NativeUsbMidi ?? null;
}

export function hasNativeAndroidUsbMidi(): boolean {
  return Boolean(getUsbMidiPlugin());
}

export async function discoverNativeAndroidAudioDevices(): Promise<{
  available: boolean;
  devices: NativeAndroidAudioDevice[];
  activeUsb: NativeAndroidAudioDevice | null;
  hardwareInfo: NativeAndroidHardwareInfo | null;
}> {
  const plugin = getRouterPlugin();
  if (!plugin) {
    return { available: false, devices: [], activeUsb: null, hardwareInfo: null };
  }
  try {
    const res = await plugin.getOutputDevices();
    const devices = Array.isArray(res?.devices) ? res.devices : [];
    const activeUsb = res?.activeUsb ?? devices.find((d) => d.isUsb) ?? null;
    const hardwareInfo = res?.hardwareInfo ?? null;
    return { available: true, devices, activeUsb, hardwareInfo };
  } catch {
    return { available: false, devices: [], activeUsb: null, hardwareInfo: null };
  }
}

export async function ensureNativeAndroidMediaRouting(
  deviceId?: number
): Promise<NativeAndroidRoutingStatus> {
  const plugin = getRouterPlugin();
  if (!plugin) {
    return {
      ok: false,
      activeDeviceId: null,
      activeDeviceName: null,
      isUsb: false,
      mode: 0,
      hardwareInfo: null,
    };
  }
  try {
    return await plugin.ensureMediaRouting(
      deviceId !== undefined ? { deviceId } : {}
    );
  } catch {
    return {
      ok: false,
      activeDeviceId: null,
      activeDeviceName: null,
      isUsb: false,
      mode: 0,
      hardwareInfo: null,
    };
  }
}

export async function startNativeDirectUsbStream(opts?: {
  deviceId?: number;
  sampleRate?: number;
  bufferFrames?: number;
}): Promise<NativeDirectUsbStreamResult> {
  const plugin = getRouterPlugin();
  if (!plugin?.startDirectUsbStream) {
    return { ok: false, message: 'Driver USB direto não disponível neste ambiente.' };
  }
  try {
    return await plugin.startDirectUsbStream(opts ?? {});
  } catch {
    return { ok: false, message: 'Falha ao iniciar stream USB direto.' };
  }
}

export async function stopNativeDirectUsbStream(): Promise<void> {
  const plugin = getRouterPlugin();
  if (!plugin?.stopDirectUsbStream) return;
  try {
    await plugin.stopDirectUsbStream();
  } catch {
    // Ignore
  }
}

export function subscribeNativeAndroidAudioChanges(
  onChanged: (payload: {
    devices: NativeAndroidAudioDevice[];
    activeUsb: NativeAndroidAudioDevice | null;
    hardwareInfo: NativeAndroidHardwareInfo | null;
  }) => void
): () => void {
  const plugin = getRouterPlugin();
  if (!plugin?.addListener) {
    return () => {};
  }
  let handle: PluginListenerHandle | null = null;
  let disposed = false;

  try {
    const maybePromise = plugin.addListener('audioDevicesChanged', (payload) => {
      if (disposed) return;
      const devices = Array.isArray(payload?.devices) ? payload.devices : [];
      const activeUsb = payload?.activeUsb ?? devices.find((d) => d.isUsb) ?? null;
      const hardwareInfo = payload?.hardwareInfo ?? null;
      onChanged({ devices, activeUsb, hardwareInfo });
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<PluginListenerHandle>).then((h) => {
        if (disposed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else {
      handle = maybePromise as PluginListenerHandle;
    }
  } catch {
    // Ignore listener errors on non-native runtime
  }

  return () => {
    disposed = true;
    try {
      void handle?.remove?.();
    } catch {
      // Ignore
    }
  };
}

export async function getNativeAndroidMidiStatus(
  forceRefresh = false
): Promise<NativeAndroidMidiStatus | null> {
  const plugin = getUsbMidiPlugin();
  if (!plugin) return null;
  try {
    const res = forceRefresh ? await plugin.refreshPorts() : await plugin.getStatus();
    if (!res) return null;
    return {
      available: Boolean(res.available),
      backend: res.backend || 'USB MIDI Nativo',
      inputs: Array.isArray(res.inputs) ? res.inputs : [],
      outputs: Array.isArray(res.outputs) ? res.outputs : [],
      usbMidiCount: typeof res.usbMidiCount === 'number' ? res.usbMidiCount : 0,
    };
  } catch {
    return null;
  }
}

export async function sendNativeAndroidMidiOutput(
  deviceName: string,
  data: number[]
): Promise<boolean> {
  const plugin = getUsbMidiPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.sendOutput({ deviceName, data });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export function subscribeNativeAndroidMidiDevices(
  onChanged: (status: NativeAndroidMidiStatus) => void
): () => void {
  const plugin = getUsbMidiPlugin();
  if (!plugin?.addListener) return () => {};
  let handle: PluginListenerHandle | null = null;
  let disposed = false;

  try {
    const maybePromise = plugin.addListener('midiDevicesChanged', (payload) => {
      if (disposed || !payload || typeof payload !== 'object') return;
      const p = payload as Partial<NativeAndroidMidiStatus>;
      onChanged({
        available: Boolean(p.available),
        backend: p.backend || 'USB MIDI Nativo',
        inputs: Array.isArray(p.inputs) ? p.inputs : [],
        outputs: Array.isArray(p.outputs) ? p.outputs : [],
        usbMidiCount: typeof p.usbMidiCount === 'number' ? p.usbMidiCount : 0,
      });
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<PluginListenerHandle>).then((h) => {
        if (disposed) void h?.remove?.();
        else handle = h;
      });
    } else {
      handle = maybePromise as PluginListenerHandle;
    }
  } catch {
    // Ignore
  }

  return () => {
    disposed = true;
    try {
      void handle?.remove?.();
    } catch {
      // Ignore
    }
  };
}

export function subscribeNativeAndroidMidiMessages(
  onMessage: (payload: { deviceName: string; data: number[] }) => void
): () => void {
  const plugin = getUsbMidiPlugin();
  if (!plugin?.addListener) return () => {};
  let handle: PluginListenerHandle | null = null;
  let disposed = false;

  try {
    const maybePromise = plugin.addListener('midiMessage', (payload) => {
      if (disposed || !payload || typeof payload !== 'object') return;
      const p = payload as { deviceName?: string; data?: number[] };
      if (!Array.isArray(p.data) || p.data.length === 0) return;
      onMessage({
        deviceName: p.deviceName || 'USB MIDI',
        data: p.data,
      });
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<PluginListenerHandle>).then((h) => {
        if (disposed) void h?.remove?.();
        else handle = h;
      });
    } else {
      handle = maybePromise as PluginListenerHandle;
    }
  } catch {
    // Ignore
  }

  return () => {
    disposed = true;
    try {
      void handle?.remove?.();
    } catch {
      // Ignore
    }
  };
}
