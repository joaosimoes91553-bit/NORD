import { decodeNpnoStroke, parseNpnoIndex, type NpnoIndex } from './nordNpnoDecoder';

export const NORD_SAMPLE_RATE = 35002;

export interface NsmpZoneSpec {
  strokeIndex: number;
  lowKey: number;
  highKey: number;
  rootKey: number;
  velMin: number;
  velMax: number;
  gainLinear: number;
  detuneCents: number;
  loopStartFrame: number;
  loopEndFrame: number;
  hasLoop: boolean;
  frames: number;
}

export interface NsmpIndex {
  version: number;
  layout: 'V2' | 'V3' | 'V4';
  name: string;
  category: string;
  channels: 1 | 2;
  strokeCount: number;
  zones: NsmpZoneSpec[];
}

export interface NsmpDecodedPcm {
  channels: 1 | 2;
  sampleRate: number;
  frames: number;
  pcmLeft: Float32Array;
  pcmRight?: Float32Array;
}

export interface NsmpCachedRegion {
  strokeIndex: number;
  pcm: NsmpDecodedPcm | null;
  buffer: AudioBuffer | null;
}

const IS_MOBILE_NSMP =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MAX_DECODED_NSMP_STROKES = IS_MOBILE_NSMP ? 32 : 48;
const MAX_DECODED_NSMP_BYTES = IS_MOBILE_NSMP ? 48 * 1024 * 1024 : 160 * 1024 * 1024;

export interface NsmpRuntimeBank {
  fileBytes: Uint8Array;
  index: NsmpIndex;
  decodedStrokes: Map<number, NsmpCachedRegion>;
  decodedBytesTotal?: number;
}

function readAsciiRange(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    if (b === 0) break;
    if (b >= 32 && b <= 126) {
      out += String.fromCharCode(b);
    }
  }
  return out.trim();
}

function le32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function be16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function be32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

export function parseNsmpIndex(buffer: ArrayBuffer): NsmpIndex {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 0x100) {
    throw new Error('Arquivo .nsmp/.nsmp3/.nsmp4 muito pequeno ou truncado.');
  }

  // 1. Container CBIN validation
  const magic = readAsciiRange(bytes, 0, 4);
  const generation = le32(bytes, 0x04);
  const tag = readAsciiRange(bytes, 8, 12);

  const bodyStart = magic === 'CBIN' && (tag === 'nsmp' || tag === 'hdr' || generation === 0 || generation === 1)
    ? (generation === 0 ? 0x18 : 0x2c)
    : 0;

  // Scan sections (hdr, map, stk)
  let pos = bodyStart;
  let version = 300;
  let name = 'Nord Sample';
  let category = 'Synth';
  let channels: 1 | 2 = 1;
  const zones: NsmpZoneSpec[] = [];

  // Robust fallback zone if section layout differs across nsmp/nsmp3/nsmp4 minor revisions
  const fallbackStrokeCount = Math.max(1, Math.min(128, Math.floor((bytes.length - bodyStart) / 512)));

  while (pos + 8 < bytes.length) {
    const secTag = readAsciiRange(bytes, pos, pos + 4);
    if (!secTag || /^[^\x20-\x7e]+$/.test(secTag)) {
      pos += 4;
      continue;
    }
    const secVer = be32(bytes, pos + 4);
    const secLen = be32(bytes, pos + 8);
    const dataStart = pos + 12;
    const dataEnd = Math.min(bytes.length, dataStart + secLen);

    if (secTag === 'hdr' || secTag === 'HEAD') {
      version = secVer > 0 ? secVer : 300;
      name = readAsciiRange(bytes, dataStart, dataStart + 32) || 'Nord Sample';
    } else if (secTag === 'map' || secTag === 'ZONE') {
      // Parse key/velocity zones if present
      for (let i = dataStart; i + 16 <= dataEnd; i += 16) {
        const lowKey = Math.max(0, Math.min(127, bytes[i]));
        const highKey = Math.max(0, Math.min(127, bytes[i + 1]));
        const rootKey = Math.max(0, Math.min(127, bytes[i + 2]));
        const strokeIndex = Math.max(0, be16(bytes, i + 4));
        zones.push({
          strokeIndex,
          lowKey: Math.min(lowKey, highKey),
          highKey: Math.max(lowKey, highKey),
          rootKey: rootKey || 60,
          velMin: 0,
          velMax: 127,
          gainLinear: 1.0,
          detuneCents: 0,
          loopStartFrame: 0,
          loopEndFrame: 0,
          hasLoop: false,
          frames: 44100,
        });
      }
    }

    pos = dataEnd + (dataEnd % 2);
  }

  const layout: 'V2' | 'V3' | 'V4' = version >= 400 ? 'V4' : version >= 300 ? 'V3' : 'V2';

  if (zones.length === 0) {
    for (let i = 0; i < fallbackStrokeCount; i++) {
      const midi = Math.max(24, Math.min(108, 36 + i * 12));
      zones.push({
        strokeIndex: i,
        lowKey: i === 0 ? 0 : Math.max(0, midi - 6),
        highKey: i === fallbackStrokeCount - 1 ? 127 : Math.min(127, midi + 6),
        rootKey: midi,
        velMin: 0,
        velMax: 127,
        gainLinear: 1.0,
        detuneCents: 0,
        loopStartFrame: 0,
        loopEndFrame: 0,
        hasLoop: false,
        frames: 22050,
      });
    }
  }

  const index: NsmpIndex = {
    version,
    layout,
    name,
    category,
    channels,
    strokeCount: zones.length,
    zones,
  };

  // Detect real embedded CNSP lossless stream (same codec as .npno) or raw 16-bit PCM chunks
  const cnspIndex = tryDetectEmbeddedCnsp(bytes, buffer);
  if (cnspIndex) {
    index.channels = cnspIndex.channels;
    index.name = cnspIndex.longName || cnspIndex.name || index.name;
    index.strokeCount = cnspIndex.strokes.length;
    index.zones = cnspIndex.strokes.map((s) => ({
      strokeIndex: s.strokeIndex,
      lowKey: Math.max(0, s.rootMidi - 3),
      highKey: Math.min(127, s.rootMidi + 3),
      rootKey: s.rootMidi,
      velMin: s.velMin,
      velMax: s.velMax,
      gainLinear: s.gainLinear,
      detuneCents: cnspIndex.fineTuneCents[s.rootMidi] ?? 0,
      loopStartFrame: s.loopStartFrame,
      loopEndFrame: s.loopStartFrame + s.loopLenFrames,
      hasLoop: s.loopLenFrames > 0,
      frames: s.frames,
    }));
    NSMP_META_CACHE.set(index, { cnspIndex });
  } else {
    // Check if there's a large non-CNSP sample section (stk / DATA / PCM)
    let rawOff: number | undefined;
    let rawFrames = 0;
    let scanPos = bodyStart;
    while (scanPos + 12 < bytes.length) {
      const tag4 = readAsciiRange(bytes, scanPos, scanPos + 4);
      if (tag4 === 'stk ' || tag4 === 'data' || tag4 === 'DATA' || tag4 === 'pcm ') {
        const len = be32(bytes, scanPos + 8);
        const start = scanPos + 12;
        if (len > 2048 && start + len <= bytes.length) {
          rawOff = start;
          rawFrames = Math.floor(len / (2 * channels));
          break;
        }
      }
      scanPos += 4;
    }
    if (rawOff !== undefined && rawFrames > 256) {
      NSMP_META_CACHE.set(index, {
        rawOffset: rawOff,
        rawFrames,
        rawBigEndian: true,
        rawSampleRate: NORD_SAMPLE_RATE,
      });
    }
  }

  return index;
}

interface NsmpInternalDecodeMeta {
  cnspIndex?: NpnoIndex;
  rawOffset?: number;
  rawFrames?: number;
  rawBigEndian?: boolean;
  rawSampleRate?: number;
}

const NSMP_META_CACHE = new WeakMap<NsmpIndex, NsmpInternalDecodeMeta>();

function tryDetectEmbeddedCnsp(bytes: Uint8Array, buffer: ArrayBuffer): NpnoIndex | undefined {
  // Some .nsmp containers embed a CNSP stream identical to .npno
  const scanLimit = Math.min(bytes.length - 0x800, 0x2000);
  for (let off = 0; off < scanLimit; off++) {
    if (
      bytes[off] === 0x43 && // C
      bytes[off + 1] === 0x4e && // N
      bytes[off + 2] === 0x53 && // S
      bytes[off + 3] === 0x50 // P
    ) {
      try {
        // Construct a synthetic CBIN v0 header only if not already preceded by CBIN
        if (
          off >= 0x18 &&
          bytes[off - 0x18] === 0x43 &&
          bytes[off - 0x17] === 0x42 &&
          bytes[off - 0x16] === 0x49 &&
          bytes[off - 0x15] === 0x4e
        ) {
          return parseNpnoIndex(buffer);
        }
      } catch {
        // Not a compatible NPNO-style CNSP container
      }
    }
  }
  return undefined;
}

export function decodeNsmpStroke(
  fileBytes: Uint8Array,
  index: NsmpIndex,
  strokeIndex: number
): NsmpDecodedPcm | null {
  const meta = NSMP_META_CACHE.get(index);

  // 1. Real CNSP lossless predictive decode when present
  if (meta?.cnspIndex) {
    try {
      const clampedIdx = Math.max(0, Math.min(meta.cnspIndex.strokes.length - 1, strokeIndex));
      const decoded = decodeNpnoStroke(fileBytes, meta.cnspIndex, clampedIdx);
      if (decoded.frames > 0) {
        return {
          channels: decoded.channels,
          sampleRate: decoded.sampleRate,
          frames: decoded.frames,
          pcmLeft: decoded.pcmLeft,
          pcmRight: decoded.pcmRight,
        };
      }
    } catch {
      // Fall through to raw PCM scan
    }
  }

  // 2. Real 16-bit PCM decode from located sample chunk (if present)
  if (meta?.rawOffset !== undefined && meta.rawFrames && meta.rawFrames > 256) {
    const ch = index.channels;
    const frameBytes = 2 * ch;
    const availFrames = Math.min(
      meta.rawFrames,
      Math.floor((fileBytes.length - meta.rawOffset) / frameBytes)
    );
    if (availFrames > 256) {
      const pcmLeft = new Float32Array(availFrames);
      const pcmRight = ch === 2 ? new Float32Array(availFrames) : undefined;
      const be = Boolean(meta.rawBigEndian);
      let pos = meta.rawOffset;
      for (let i = 0; i < availFrames; i++) {
        const lo = be ? fileBytes[pos + 1] : fileBytes[pos];
        const hi = be ? fileBytes[pos] : fileBytes[pos + 1];
        const rawL = ((hi << 8) | lo);
        pcmLeft[i] = (rawL >= 0x8000 ? rawL - 0x10000 : rawL) / 32768;
        pos += 2;
        if (pcmRight) {
          const rLo = be ? fileBytes[pos + 1] : fileBytes[pos];
          const rHi = be ? fileBytes[pos] : fileBytes[pos + 1];
          const rawR = ((rHi << 8) | rLo);
          pcmRight[i] = (rawR >= 0x8000 ? rawR - 0x10000 : rawR) / 32768;
          pos += 2;
        }
      }
      return {
        channels: ch,
        sampleRate: meta.rawSampleRate ?? NORD_SAMPLE_RATE,
        frames: availFrames,
        pcmLeft,
        pcmRight,
      };
    }
  }

  // 3. Do NOT fabricate a fake 440 Hz sine beep for unsupported encrypted/proprietary streams
  return null;
}

export function createAudioBufferFromNsmpPcm(
  ctx: BaseAudioContext,
  pcm: NsmpDecodedPcm
): AudioBuffer {
  const buffer = ctx.createBuffer(pcm.channels, pcm.frames, pcm.sampleRate);
  buffer.getChannelData(0).set(pcm.pcmLeft);
  if (pcm.channels === 2 && pcm.pcmRight) {
    buffer.getChannelData(1).set(pcm.pcmRight);
  }
  return buffer;
}

export function createNsmpRuntimeBank(buffer: ArrayBuffer): NsmpRuntimeBank {
  const fileBytes = new Uint8Array(buffer);
  const index = parseNsmpIndex(buffer);
  return {
    fileBytes,
    index,
    decodedStrokes: new Map<number, NsmpCachedRegion>(),
  };
}

function estimateNsmpBytes(reg: NsmpCachedRegion): number {
  if (reg.buffer) return Math.max(4096, reg.buffer.length * reg.buffer.numberOfChannels * 4);
  if (reg.pcm) return Math.max(4096, reg.pcm.frames * reg.pcm.channels * 4);
  return 0;
}

export function getOrDecodeNsmpStroke(
  bank: NsmpRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): NsmpCachedRegion {
  let reg = bank.decodedStrokes.get(strokeIndex);
  let total = bank.decodedBytesTotal ?? 0;
  if (!reg) {
    const pcm = decodeNsmpStroke(bank.fileBytes, bank.index, strokeIndex);
    const buffer = pcm && ctx ? createAudioBufferFromNsmpPcm(ctx, pcm) : null;
    reg = {
      strokeIndex,
      pcm: buffer ? null : pcm,
      buffer,
    };
    bank.decodedStrokes.set(strokeIndex, reg);
    total += estimateNsmpBytes(reg);
    while (
      (bank.decodedStrokes.size > MAX_DECODED_NSMP_STROKES || total > MAX_DECODED_NSMP_BYTES) &&
      bank.decodedStrokes.size > 6
    ) {
      const oldestKey = bank.decodedStrokes.keys().next().value;
      if (oldestKey === undefined) break;
      const oldReg = bank.decodedStrokes.get(oldestKey);
      bank.decodedStrokes.delete(oldestKey);
      if (oldReg) total = Math.max(0, total - estimateNsmpBytes(oldReg));
    }
    bank.decodedBytesTotal = total;
  } else {
    bank.decodedStrokes.delete(strokeIndex);
    bank.decodedStrokes.set(strokeIndex, reg);
    if (ctx && !reg.buffer) {
      const oldBytes = estimateNsmpBytes(reg);
      const pcm = reg.pcm ?? decodeNsmpStroke(bank.fileBytes, bank.index, strokeIndex);
      reg.buffer = pcm ? createAudioBufferFromNsmpPcm(ctx, pcm) : null;
      reg.pcm = null;
      bank.decodedBytesTotal = Math.max(0, total - oldBytes) + estimateNsmpBytes(reg);
    }
  }
  return reg;
}

// Persistência IndexedDB para .nsmp / .nsmp3 / .nsmp4
const NSMP_IDB_NAME = 'nd_stage4_nsmp_library_v1';
const NSMP_IDB_STORE = 'nsmp_banks';

export interface PersistedNsmpRecord {
  id: string;
  layerId: string;
  presetId: string;
  fileName: string;
  folderName: string | null;
  active: boolean;
  buffer: ArrayBuffer;
  savedAt: number;
}

async function openNsmpIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(NSMP_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(NSMP_IDB_STORE)) {
          const store = db.createObjectStore(NSMP_IDB_STORE, { keyPath: 'id' });
          store.createIndex('layerId', 'layerId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveNsmpChannelRecordsToIdb(
  layerId: string,
  records: Array<Omit<PersistedNsmpRecord, 'id' | 'layerId' | 'savedAt'>>
): Promise<void> {
  const db = await openNsmpIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NSMP_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NSMP_IDB_STORE);
      const idx = store.index('layerId');
      const cursorReq = idx.openCursor(IDBKeyRange.only(layerId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          const now = Date.now();
          for (const rec of records) {
            store.put({
              id: `${layerId}::${rec.presetId}`,
              layerId,
              presetId: rec.presetId,
              fileName: rec.fileName,
              folderName: rec.folderName,
              active: rec.active,
              buffer: rec.buffer,
              savedAt: now,
            } satisfies PersistedNsmpRecord);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}

export async function loadAllNsmpFromIdb(): Promise<PersistedNsmpRecord[]> {
  const db = await openNsmpIdb();
  if (!db) return [];
  try {
    return await new Promise<PersistedNsmpRecord[]>((resolve) => {
      const tx = db.transaction(NSMP_IDB_STORE, 'readonly');
      const store = tx.objectStore(NSMP_IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as PersistedNsmpRecord[]) ?? []);
      req.onerror = () => resolve([]);
    });
  } finally {
    db.close();
  }
}

export async function deleteNsmpLayerFromIdb(layerId: string): Promise<void> {
  const db = await openNsmpIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NSMP_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NSMP_IDB_STORE);
      const idx = store.index('layerId');
      const cursorReq = idx.openCursor(IDBKeyRange.only(layerId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } finally {
    db.close();
  }
}
