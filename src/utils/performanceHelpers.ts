import type { MidiMapping } from '../types/midiAudio';

export interface RenderEnvProbe {
  userAgent?: string;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  coarsePointer?: boolean;
  innerWidth?: number;
  webglSupported?: boolean;
  webglRenderer?: string | null;
}

const SOFTWARE_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|apple software|software renderer|gdi generic|microsoft basic render|intel\(?r?\)? hd graphics 3000/i;

let cachedWebglProbe: { supported: boolean; renderer: string | null } | null = null;

function probeBrowserWebgl(): { supported: boolean; renderer: string | null } {
  if (cachedWebglProbe) return cachedWebglProbe;
  if (typeof document === 'undefined') {
    cachedWebglProbe = { supported: true, renderer: null };
    return cachedWebglProbe;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) {
      cachedWebglProbe = { supported: false, renderer: null };
      return cachedWebglProbe;
    }
    let renderer: string | null = null;
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const raw = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        renderer = typeof raw === 'string' ? raw : null;
      } else {
        const raw = gl.getParameter(gl.RENDERER);
        renderer = typeof raw === 'string' ? raw : null;
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // Ignore WebGL parameter probe failures
    }
    cachedWebglProbe = { supported: true, renderer };
    return cachedWebglProbe;
  } catch {
    cachedWebglProbe = { supported: false, renderer: null };
    return cachedWebglProbe;
  }
}

export function detectConstrainedRenderEnv(env?: RenderEnvProbe): boolean {
  if (env) {
    if (env.userAgent && /Android|iPhone|iPad|iPod/i.test(env.userAgent)) return true;
    if (typeof env.deviceMemory === 'number' && env.deviceMemory <= 4) return true;
    if (typeof env.hardwareConcurrency === 'number' && env.hardwareConcurrency > 0 && env.hardwareConcurrency <= 4) {
      return true;
    }
    if (env.coarsePointer && typeof env.innerWidth === 'number' && env.innerWidth <= 1400) return true;
    if (env.webglSupported === false) return true;
    if (env.webglRenderer && SOFTWARE_RENDERER_RE.test(env.webglRenderer)) return true;
    return false;
  }

  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const webgl = probeBrowserWebgl();
  return detectConstrainedRenderEnv({
    userAgent: nav.userAgent,
    deviceMemory: nav.deviceMemory,
    hardwareConcurrency: nav.hardwareConcurrency,
    coarsePointer:
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches,
    innerWidth: window.innerWidth,
    webglSupported: webgl.supported,
    webglRenderer: webgl.renderer,
  });
}

export function shouldProbeWindowsAsioBridge(env?: {
  electronPlatform?: string;
  navigatorPlatform?: string;
  isAndroid?: boolean;
  isDesktopOrLocal?: boolean;
}): boolean {
  if (!env) {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const w = window as Window & { electronAPI?: { platform?: string } };
    return shouldProbeWindowsAsioBridge({
      electronPlatform: w.electronAPI?.platform,
      navigatorPlatform: navigator.platform,
      isAndroid: /Android/i.test(navigator.userAgent),
      isDesktopOrLocal: true,
    });
  }
  if (env.isAndroid || env.isDesktopOrLocal === false) return false;
  if (env.electronPlatform) return env.electronPlatform === 'win32';
  if (env.navigatorPlatform) return /win/i.test(env.navigatorPlatform);
  return false;
}

export interface MidiMappingIndex {
  byKey: Map<string, MidiMapping[]>;
  pb: MidiMapping[];
}

const EMPTY_MIDI_MAPPINGS: MidiMapping[] = [];

export function buildMidiMappingIndex(mappings: MidiMapping[]): MidiMappingIndex {
  const byKey = new Map<string, MidiMapping[]>();
  const pb: MidiMapping[] = [];
  for (let i = 0; i < mappings.length; i++) {
    const m = mappings[i];
    if (m.msgType === 'pb') {
      pb.push(m);
      continue;
    }
    const key = `${m.msgType}:${m.number}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.push(m);
    } else {
      byKey.set(key, [m]);
    }
  }
  return { byKey, pb };
}

export function lookupMidiMappings(
  index: MidiMappingIndex,
  status: number,
  d1: number,
  d2: number,
  ch: number,
  disableModWheel: boolean,
  disablePitchBend: boolean
): MidiMapping[] {
  let candidates: MidiMapping[] | undefined;
  if (status === 0xb0) {
    candidates = index.byKey.get(`cc:${d1}`);
  } else if (status === 0x90 && d2 > 0) {
    candidates = index.byKey.get(`note:${d1}`);
  } else if (status === 0xe0) {
    candidates = index.pb;
  } else if (status === 0xc0) {
    candidates = index.byKey.get(`pc:${d1}`);
  }
  if (!candidates || candidates.length === 0) {
    return EMPTY_MIDI_MAPPINGS;
  }

  let matched: MidiMapping[] | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const m = candidates[i];
    if (disableModWheel && m.controlId === 'wheel:mod') continue;
    if (disablePitchBend && m.controlId === 'wheel:pitch') continue;
    if (m.channel !== 0 && m.channel !== ch) continue;
    if (!matched) matched = [];
    matched.push(m);
  }
  return matched ?? EMPTY_MIDI_MAPPINGS;
}

export interface ActiveNoteDiff {
  added: number[];
  removed: number[];
  unchanged: boolean;
}

export function diffActiveNotes(prev: Set<number>, next: Set<number>): ActiveNoteDiff {
  if (prev === next) {
    return { added: [], removed: [], unchanged: true };
  }
  const added: number[] = [];
  const removed: number[] = [];

  next.forEach((n) => {
    if (!prev.has(n)) added.push(n);
  });
  prev.forEach((n) => {
    if (!next.has(n)) removed.push(n);
  });

  return {
    added,
    removed,
    unchanged: added.length === 0 && removed.length === 0,
  };
}
