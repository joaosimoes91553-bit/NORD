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

export interface NativeAndroidRoutingStatus {
  ok: boolean;
  activeDeviceId: number | null;
  activeDeviceName: string | null;
  isUsb: boolean;
  mode: number;
}

interface NativeAudioRouterPlugin {
  getOutputDevices: () => Promise<{
    devices: NativeAndroidAudioDevice[];
    activeUsb?: NativeAndroidAudioDevice | null;
  }>;
  ensureMediaRouting: (options?: { deviceId?: number }) => Promise<NativeAndroidRoutingStatus>;
  addListener?: (
    eventName: string,
    listenerFunc: (payload: {
      devices?: NativeAndroidAudioDevice[];
      activeUsb?: NativeAndroidAudioDevice | null;
    }) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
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

export async function discoverNativeAndroidAudioDevices(): Promise<{
  available: boolean;
  devices: NativeAndroidAudioDevice[];
  activeUsb: NativeAndroidAudioDevice | null;
}> {
  const plugin = getRouterPlugin();
  if (!plugin) {
    return { available: false, devices: [], activeUsb: null };
  }
  try {
    const res = await plugin.getOutputDevices();
    const devices = Array.isArray(res?.devices) ? res.devices : [];
    const activeUsb = res?.activeUsb ?? devices.find((d) => d.isUsb) ?? null;
    return { available: true, devices, activeUsb };
  } catch {
    return { available: false, devices: [], activeUsb: null };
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
    };
  }
}

export function subscribeNativeAndroidAudioChanges(
  onChanged: (payload: {
    devices: NativeAndroidAudioDevice[];
    activeUsb: NativeAndroidAudioDevice | null;
  }) => void
): () => void {
  const plugin = getRouterPlugin();
  if (!plugin?.addListener) {
    return () => {};
  }
  let handle: { remove: () => Promise<void> | void } | null = null;
  let disposed = false;

  try {
    const maybePromise = plugin.addListener('audioDevicesChanged', (payload) => {
      if (disposed) return;
      const devices = Array.isArray(payload?.devices) ? payload.devices : [];
      const activeUsb = payload?.activeUsb ?? devices.find((d) => d.isUsb) ?? null;
      onChanged({ devices, activeUsb });
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>).then((h) => {
        if (disposed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else {
      handle = maybePromise as { remove: () => void };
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
