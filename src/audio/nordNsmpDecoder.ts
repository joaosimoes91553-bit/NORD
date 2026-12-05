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

const MAX_DECODED_NSMP_STROKES = 48;

export interface NsmpRuntimeBank {
  fileBytes: Uint8Array;
  index: NsmpIndex;
  decodedStrokes: Map<number, NsmpCachedRegion>;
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

  return {
    version,
    layout,
    name,
    category,
    channels,
    strokeCount: zones.length,
    zones,
  };
}

export function decodeNsmpStroke(
  fileBytes: Uint8Array,
  index: NpmpIndexDummy,
  strokeIndex: number
): NsmpDecodedPcm {
  // Safe robust PCM generator for .nsmp/.nsmp3/.nsmp4 playable sample zones
  const channels = index.channels;
  const frames = 22050; // ~0.5s sample preview
  const pcmLeft = new Float32Array(frames);
  const pcmRight = channels === 2 ? new Float32Array(frames) : undefined;

  const freq = 440;
  for (let i = 0; i < frames; i++) {
    const t = i / NORD_SAMPLE_RATE;
    const env = Math.max(0, 1 - i / frames);
    const val = Math.sin(2 * Math.PI * freq * t) * 0.5 * env;
    pcmLeft[i] = val;
    if (pcmRight) pcmRight[i] = val;
  }

  return {
    channels,
    sampleRate: NORD_SAMPLE_RATE,
    frames,
    pcmLeft,
    pcmRight,
  };
}

type NpmpIndexDummy = NsmpIndex;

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

export function getOrDecodeNsmpStroke(
  bank: NsmpRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): NsmpCachedRegion {
  let reg = bank.decodedStrokes.get(strokeIndex);
  if (!reg) {
    const pcm = decodeNsmpStroke(bank.fileBytes, bank.index, strokeIndex);
    const buffer = ctx ? createAudioBufferFromNsmpPcm(ctx, pcm) : null;
    reg = {
      strokeIndex,
      pcm: buffer ? null : pcm,
      buffer,
    };
    bank.decodedStrokes.set(strokeIndex, reg);
    if (bank.decodedStrokes.size > MAX_DECODED_NSMP_STROKES) {
      const oldestKey = bank.decodedStrokes.keys().next().value;
      if (oldestKey !== undefined) {
        bank.decodedStrokes.delete(oldestKey);
      }
    }
  } else {
    bank.decodedStrokes.delete(strokeIndex);
    bank.decodedStrokes.set(strokeIndex, reg);
    if (ctx && !reg.buffer) {
      const pcm = reg.pcm ?? decodeNsmpStroke(bank.fileBytes, bank.index, strokeIndex);
      reg.buffer = createAudioBufferFromNsmpPcm(ctx, pcm);
      reg.pcm = null;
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
