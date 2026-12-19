import { readFileSlice } from '../utils/ns4Inspector';

export const NORD_SAMPLE_RATE = 35002;
export const NPNO_BLOCK_WORDS = 511;
export const NPNO_OVERLAP = 64;
export const MAX_ORDER = 4;
export const NPNO_LADDER_UNITY = 0x00800000;
export const NPNO_DECAY_PER_UNIT = 0.024;

export const NPNO_ANCHOR_MIDI_NOTES = [36, 48, 60, 72, 84] as const;

const REACH_MED = [
  127, 105, 99, 91, 83, 75, 67, 61, 55, 51, 47, 43, 39, 37, 31, 29, 25, 21, 17, 15, 11,
] as const;

export interface NpnoStrokeMeta {
  strokeIndex: number;
  recordIndex: number;
  rootMidi: number;
  audioOffsetInBody: number;
  bank: number;
  layer: number;
  frames: number;
  blocks: number;
  seeds: [Int16Array, Int16Array];
  loopStartFrame: number;
  loopLenFrames: number;
  decayRaw: number;
  decayDbPerSec: number;
  trimRaw: number;
  thresholdRaw: number;
  effectiveThreshold: number;
  gainLinear: number;
  velMin: number;
  velMax: number;
}

export interface NpnoIndex {
  generation: number;
  streamVersion: number;
  libraryVersion: 4 | 5 | 6;
  isV6: boolean;
  bodyStart: number;
  bodyEnd: number;
  channels: 1 | 2;
  strokeCount: number;
  name: string;
  variant: string;
  longName: string;
  description: string;
  libGainTenths: number;
  keyMap: Uint8Array;
  fineTuneCents: Float32Array;
  roots: Uint8Array;
  strokes: NpnoStrokeMeta[];
  strokesByRoot: Map<number, NpnoStrokeMeta[]>;
  coveredRoots: number[];
}

export interface NpnoDecodedPcm {
  channels: 1 | 2;
  sampleRate: number;
  frames: number;
  pcmLeft: Float32Array;
  pcmRight?: Float32Array;
}

export interface CachedRegion {
  strokeIndex: number;
  pcm: NpnoDecodedPcm | null;
  buffer: AudioBuffer | null;
}

const IS_MOBILE_NPNO =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MAX_DECODED_NPNO_STROKES = IS_MOBILE_NPNO ? 88 : 200;
const MAX_DECODED_NPNO_BYTES = IS_MOBILE_NPNO ? 80 * 1024 * 1024 : 256 * 1024 * 1024;

let lastUserPlayMs = 0;

/** Notify decoder that user is actively playing notes so background warming yields CPU cleanly. */
export function markNpnoUserPlaying(): void {
  lastUserPlayMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function isUserActivelyPlaying(): boolean {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return lastUserPlayMs > 0 && now - lastUserPlayMs < 420;
}

// Inline Blob Web Worker for off-main-thread .npno predictive PCM decoding (zero Vite/bundler config required)
interface WorkerDecodeResult {
  channels: 1 | 2;
  frames: number;
  pcmLeft: ArrayBuffer;
  pcmRight?: ArrayBuffer;
}

const NPNO_WORKER_CODE = `
const NPNO_BLOCK_WORDS = 511;
const NPNO_OVERLAP = 64;
const MAX_ORDER = 4;
let scratchLen = 0;
let scratch0 = new Int32Array(0);
let scratch1 = new Int32Array(0);
function getScratch(n) {
  if (n > scratchLen) {
    scratchLen = n;
    scratch0 = new Int32Array(n);
    scratch1 = new Int32Array(n);
  }
  return [scratch0, scratch1];
}
function be16(bytes, off) {
  return ((bytes[off] << 8) | bytes[off + 1]) >>> 0;
}
self.onmessage = function(e) {
  const msg = e.data;
  const id = msg.id;
  try {
    const fileBytes = new Uint8Array(msg.slice);
    const channels = msg.channels;
    const totalFrames = msg.frames;
    const blocks = msg.blocks;
    const baseOffset = msg.baseOffset;
    const seeds0 = msg.seed0;
    const seeds1 = msg.seed1;
    const pcmLeft = new Float32Array(totalFrames);
    const pcmRight = channels === 2 ? new Float32Array(totalFrames) : null;
    if (totalFrames > 0 && blocks > 0) {
      const blockBytes = NPNO_BLOCK_WORDS * 2 * channels;
      const h0 = new Int32Array([seeds0[3], seeds0[2], seeds0[1], seeds0[0]]);
      const h1 = new Int32Array([seeds1[3], seeds1[2], seeds1[1], seeds1[0]]);
      const histories = [h0, h1];
      const maxBlockFrames = 8 * (blockBytes - 2) + 8;
      const blockBuf = getScratch(maxBlockFrames);
      let emitted = 0;
      for (let b = 0; b < blocks && emitted < totalFrames; b++) {
        const rawOffset = baseOffset + b * blockBytes;
        if (rawOffset < 0 || rawOffset + 2 > fileBytes.length) break;
        const headerWord = be16(fileBytes, rawOffset);
        const headerByte = headerWord & 0xff;
        const width = headerByte & 0x1f;
        const order = headerByte >> 5;
        if (headerByte >= 0xa0 || order === 0 || order > MAX_ORDER || width === 0 || width > 16) break;
        const blockFrames = Math.floor((8 * (blockBytes - 2)) / (width * channels));
        const owned = Math.max(0, blockFrames - NPNO_OVERLAP);
        if (owned <= 0) break;
        const blockLimit = Math.min(fileBytes.length, rawOffset + blockBytes);
        let bytePos = rawOffset + 2;
        let bitBuf = 0;
        let bitsInBuf = 0;
        const widthMask = (1 << width) - 1;
        const signBit = 1 << (width - 1);
        const signSub = 1 << width;
        for (let f = 0; f < blockFrames; f++) {
          for (let c = 0; c < channels; c++) {
            while (bitsInBuf < width) {
              const nextWord = bytePos + 1 < blockLimit ? be16(fileBytes, bytePos) : 0;
              bytePos += 2;
              bitBuf = (bitBuf | (nextWord << bitsInBuf)) >>> 0;
              bitsInBuf += 16;
            }
            const u = (bitBuf & widthMask) >>> 0;
            bitBuf >>>= width;
            bitsInBuf -= width;
            const residual = (u & signBit) !== 0 ? u - signSub : u;
            const h = histories[c];
            let pred = 0;
            if (order === 1) pred = h[0];
            else if (order === 2) pred = 2 * h[0] - h[1];
            else if (order === 3) pred = 3 * h[0] - 3 * h[1] + h[2];
            else if (order === 4) pred = 4 * h[0] - 6 * h[1] + 4 * h[2] - h[3];
            const sample = (pred + residual) | 0;
            h[3] = h[2]; h[2] = h[1]; h[1] = h[0]; h[0] = sample;
            blockBuf[c][f] = sample;
          }
        }
        for (let c = 0; c < channels; c++) {
          const h = histories[c];
          const bb = blockBuf[c];
          for (let j = 0; j < 4; j++) {
            const idx = owned - 1 - j;
            h[j] = idx >= 0 ? bb[idx] : 0;
          }
        }
        const toEmit = Math.min(owned, totalFrames - emitted);
        const b0 = blockBuf[0];
        if (pcmRight) {
          const b1 = blockBuf[1];
          for (let f = 0; f < toEmit; f++) {
            const sL = b0[f];
            pcmLeft[emitted + f] = (sL < -32768 ? -32768 : sL > 32767 ? 32767 : sL) / 32768;
            const sR = b1[f];
            pcmRight[emitted + f] = (sR < -32768 ? -32768 : sR > 32767 ? 32767 : sR) / 32768;
          }
        } else {
          for (let f = 0; f < toEmit; f++) {
            const sL = b0[f];
            pcmLeft[emitted + f] = (sL < -32768 ? -32768 : sL > 32767 ? 32767 : sL) / 32768;
          }
        }
        emitted += toEmit;
      }
    }
    const transfers = [pcmLeft.buffer];
    const res = { channels, frames: totalFrames, pcmLeft: pcmLeft.buffer };
    if (pcmRight) {
      res.pcmRight = pcmRight.buffer;
      transfers.push(pcmRight.buffer);
    }
    self.postMessage({ id, ok: true, result: res }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : 'Decode error' });
  }
};
`;

let npnoWorker: Worker | null = null;
let npnoWorkerDisabled = false;
let npnoWorkerSeq = 1;
const npnoWorkerPending = new Map<
  number,
  { resolve: (r: WorkerDecodeResult) => void; reject: (e: Error) => void }
>();

function getNpnoWorker(): Worker | null {
  if (npnoWorkerDisabled || typeof Worker === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  if (npnoWorker) return npnoWorker;
  try {
    const blob = new Blob([NPNO_WORKER_CODE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: WorkerDecodeResult; error?: string }>) => {
      const entry = npnoWorkerPending.get(ev.data.id);
      if (!entry) return;
      npnoWorkerPending.delete(ev.data.id);
      if (ev.data.ok && ev.data.result) entry.resolve(ev.data.result);
      else entry.reject(new Error(ev.data.error || 'NPNO worker decode failed'));
    };
    w.onerror = () => {
      npnoWorkerDisabled = true;
      npnoWorkerPending.forEach((p) => p.reject(new Error('NPNO worker unavailable')));
      npnoWorkerPending.clear();
      try {
        w.terminate();
      } catch {
        // ignore
      }
      npnoWorker = null;
    };
    npnoWorker = w;
    return w;
  } catch {
    npnoWorkerDisabled = true;
    return null;
  }
}

async function decodeNpnoSliceOffThread(
  slice: Uint8Array,
  index: NpnoIndex,
  stroke: NpnoStrokeMeta,
  sliceBaseOffset: number
): Promise<NpnoDecodedPcm> {
  const worker = getNpnoWorker();
  if (!worker) {
    return decodeNpnoStroke(slice, index, stroke.strokeIndex, sliceBaseOffset);
  }
  const copy = new Uint8Array(slice.byteLength);
  copy.set(slice);
  const id = npnoWorkerSeq++;
  const baseOffset = index.bodyStart + stroke.audioOffsetInBody - sliceBaseOffset;
  try {
    const result = await new Promise<WorkerDecodeResult>((resolve, reject) => {
      npnoWorkerPending.set(id, { resolve, reject });
      worker.postMessage(
        {
          id,
          slice: copy.buffer,
          channels: index.channels,
          frames: stroke.frames,
          blocks: stroke.blocks,
          baseOffset,
          seed0: [stroke.seeds[0][0], stroke.seeds[0][1], stroke.seeds[0][2], stroke.seeds[0][3]],
          seed1: [stroke.seeds[1][0], stroke.seeds[1][1], stroke.seeds[1][2], stroke.seeds[1][3]],
        },
        [copy.buffer]
      );
    });
    return {
      channels: result.channels,
      sampleRate: NORD_SAMPLE_RATE,
      frames: result.frames,
      pcmLeft: new Float32Array(result.pcmLeft),
      pcmRight: result.pcmRight ? new Float32Array(result.pcmRight) : undefined,
    };
  } catch {
    return decodeNpnoStroke(slice, index, stroke.strokeIndex, sliceBaseOffset);
  }
}

let scratchBlockLen = 0;
let scratchBlock0 = new Int32Array(0);
let scratchBlock1 = new Int32Array(0);

function getScratchBlockBufs(needed: number): [Int32Array, Int32Array] {
  if (needed > scratchBlockLen) {
    scratchBlockLen = needed;
    scratchBlock0 = new Int32Array(needed);
    scratchBlock1 = new Int32Array(needed);
  }
  return [scratchBlock0, scratchBlock1];
}

export interface NpnoRuntimeBank {
  fileBytes: Uint8Array | null;
  sourceFile?: File;
  fileSizeBytes: number;
  isStreamed: boolean;
  index: NpnoIndex;
  decodedStrokes: Map<number, CachedRegion>;
  decodedBytesTotal?: number;
  pendingDecodes?: Map<number, Promise<CachedRegion>>;
  warmScheduled?: boolean;
  prefetchQueue?: number[];
  prefetchRunning?: boolean;
  priorityQueue?: number[];
  priorityRunning?: boolean;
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

function be16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function beI16(bytes: Uint8Array, offset: number): number {
  const u = be16(bytes, offset);
  return u >= 0x8000 ? u - 0x10000 : u;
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

function le32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function thresholdToTopVelocity(threshold: number): number {
  const clamped = Math.max(0, Math.min(200, threshold));
  const step = Math.floor(clamped / 10);
  const low = REACH_MED[step] ?? 11;
  const high = REACH_MED[step + 1] ?? low;
  const rem = clamped % 10;
  return low - Math.ceil(((low - high) * rem) / 10);
}

export function parseNpnoIndex(buffer: ArrayBuffer, totalFileSize?: number): NpnoIndex {
  const bytes = new Uint8Array(buffer);
  const effectiveLen = totalFileSize ?? bytes.length;
  if (bytes.length < 0x800 || effectiveLen < 0x800) {
    throw new Error('Arquivo .npno muito pequeno ou truncado.');
  }

  // Container externo CBIN
  const magic = readAsciiRange(bytes, 0, 4);
  if (magic !== 'CBIN') {
    throw new Error(`Assinatura CBIN inválida ("${magic || 'desconhecida'}").`);
  }

  const generation = le32(bytes, 0x04);
  if (generation !== 0 && generation !== 1) {
    throw new Error(`Geração CBIN não suportada: ${generation} (esperado 0 ou 1).`);
  }

  const tag = readAsciiRange(bytes, 8, 12);
  if (tag !== 'npno') {
    throw new Error(`Tag de container inválida ("${tag || 'desconhecida'}"), esperado "npno".`);
  }

  const bodyStart = generation === 0 ? 0x18 : 0x2c;
  const bodyEnd = generation === 0 ? effectiveLen - 2 : effectiveLen;
  if (bodyEnd <= bodyStart + 0x732) {
    throw new Error('Corpo CNSP truncado no arquivo .npno.');
  }

  // Stream interno CNSP (offsets relativos ao início do body)
  const cnspSig = readAsciiRange(bytes, bodyStart, bodyStart + 4);
  if (cnspSig !== 'CNSP') {
    throw new Error(`Assinatura interna CNSP inválida ("${cnspSig || 'desconhecida'}").`);
  }

  const streamVersion = be16(bytes, bodyStart + 0x04);
  if (streamVersion < 0x300 || streamVersion > 0x4ff) {
    throw new Error(
      `Versão CNSP não suportada: 0x${streamVersion.toString(16)} (esperado v4, v5 0x450 ou v6 0x464).`
    );
  }
  const libraryVersion: 4 | 5 | 6 =
    streamVersion >= 0x464 ? 6 : streamVersion >= 0x450 ? 5 : 4;
  const isV6 = libraryVersion === 6;

  const rawChannels = be16(bytes, bodyStart + 0x61e);
  if (rawChannels !== 1 && rawChannels !== 2) {
    throw new Error(`Número de canais inválido (${rawChannels}); esperado 1 ou 2.`);
  }
  const channels: 1 | 2 = rawChannels;
  const strokeCount = be16(bytes, bodyStart + 0x620);

  // Metadados ASCII
  const combinedName = readAsciiRange(bytes, bodyStart + 0x1c, bodyStart + 0x3c);
  const hashIdx = combinedName.indexOf('#');
  const name = (hashIdx >= 0 ? combinedName.slice(0, hashIdx) : combinedName).trim() || 'Nord Piano';
  const variant = hashIdx >= 0 ? combinedName.slice(hashIdx + 1).trim() : '';
  const longName = isV6 ? readAsciiRange(bytes, bodyStart + 0x3c, bodyStart + 0x5c) : '';
  const description = isV6 ? readAsciiRange(bytes, bodyStart + 0x5c, bodyStart + 0x7c) : '';

  // keyMap (128 bytes em 0x8c)
  const keyMap = new Uint8Array(128);
  keyMap.set(bytes.subarray(bodyStart + 0x8c, bodyStart + 0x8c + 128));

  // fineTuneCents (128 bytes signed int8 * 0.7 em 0x18c)
  const fineTuneCents = new Float32Array(128);
  for (let i = 0; i < 128; i++) {
    const raw = bytes[bodyStart + 0x18c + i];
    const signed = raw >= 128 ? raw - 256 : raw;
    fineTuneCents[i] = signed * 0.7;
  }

  // Ganho global da biblioteca (int8 em 0x40c, em décimos de dB)
  const rawLibGain = bytes[bodyStart + 0x40c];
  const libGainTenths = rawLibGain >= 128 ? rawLibGain - 256 : rawLibGain;

  // Reconstruir lista roots de tamanho strokeCount lendo 128 contagens uint16 BE em 0x622
  const roots = new Uint8Array(strokeCount);
  let rootCursor = 0;
  for (let note = 0; note < 128 && rootCursor < strokeCount; note++) {
    const cnt = be16(bytes, bodyStart + 0x622 + note * 2);
    for (let k = 0; k < cnt && rootCursor < strokeCount; k++) {
      roots[rootCursor++] = note;
    }
  }

  // Ler registros de 118 bytes a partir de 0x732 e filtrar bank === 0
  const RECORD_SIZE = 118;
  const dirStart = bodyStart + 0x732;
  const availableDirBytes = Math.max(0, Math.min(bytes.length, bodyEnd) - dirStart);
  const maxRecords = Math.min(strokeCount, Math.floor(availableDirBytes / RECORD_SIZE));

  const strokes: NpnoStrokeMeta[] = [];
  const strokesByRoot = new Map<number, NpnoStrokeMeta[]>();

  for (let i = 0; i < maxRecords; i++) {
    const recOff = dirStart + i * RECORD_SIZE;
    const bank = bytes[recOff + 0x04];
    if (bank !== 0) continue;

    const rootMidi = i < rootCursor ? roots[i] : 60;
    const audioOffsetInBody = be32(bytes, recOff + 0x00);
    const layer = bytes[recOff + 0x05];
    const frames = be32(bytes, recOff + 0x06);
    const blocks = be16(bytes, recOff + 0x0a);

    const seed0 = new Int16Array(4);
    const seed1 = new Int16Array(4);
    for (let j = 0; j < 4; j++) {
      seed0[j] = beI16(bytes, recOff + 0x0c + j * 2);
      seed1[j] = beI16(bytes, recOff + 0x14 + j * 2);
    }

    const loopStartFrame = be32(bytes, recOff + 0x1c);
    const loopLenFrames = be32(bytes, recOff + 0x20);
    const decayRaw = be32(bytes, recOff + 0x2e);
    const trimRaw = beI16(bytes, recOff + 0x34);
    const thresholdRaw = bytes[recOff + 0x74];

    let gainDb = libGainTenths / 10;
    if (isV6) {
      gainDb = Math.min(10.8, gainDb + -trimRaw * 0.1);
    } else {
      if (trimRaw < 0) gainDb = -120;
      else gainDb -= trimRaw;
    }
    if (gainDb > -90) {
      gainDb = Math.max(-18, Math.min(12, gainDb));
    }
    const gainLinear = gainDb <= -90 ? 0.0001 : Math.pow(10, gainDb / 20);

    const decayDbPerSec =
      loopLenFrames > 0 && decayRaw > 0 && decayRaw < NPNO_LADDER_UNITY
        ? (NPNO_LADDER_UNITY - decayRaw) * NPNO_DECAY_PER_UNIT
        : 0;

    const stroke: NpnoStrokeMeta = {
      strokeIndex: strokes.length,
      recordIndex: i,
      rootMidi,
      audioOffsetInBody,
      bank,
      layer,
      frames,
      blocks,
      seeds: [seed0, seed1],
      loopStartFrame,
      loopLenFrames,
      decayRaw,
      decayDbPerSec,
      trimRaw,
      thresholdRaw,
      effectiveThreshold: thresholdRaw,
      gainLinear,
      velMin: 0,
      velMax: 127,
    };

    strokes.push(stroke);
    const bucket = strokesByRoot.get(rootMidi);
    if (bucket) bucket.push(stroke);
    else strokesByRoot.set(rootMidi, [stroke]);
  }

  // Calcular janelas de velocity por rootMidi
  const scale = isV6 ? 1 : 5;
  for (const list of strokesByRoot.values()) {
    list.sort((a, b) => a.layer - b.layer);

    if (list.length === 1) {
      list[0].effectiveThreshold = 0;
      list[0].velMin = 0;
      list[0].velMax = 127;
      continue;
    }

    let prevLouderLayer: number | undefined;
    for (const s of list) {
      const effectiveThresh =
        isV6 && s.thresholdRaw > 0
          ? s.thresholdRaw
          : Math.ceil(((prevLouderLayer ?? 0) * scale + s.layer * scale) / 2);
      s.effectiveThreshold = effectiveThresh;
      prevLouderLayer = s.layer;
    }

    list.sort((a, b) => a.effectiveThreshold - b.effectiveThreshold);
    const topVels = list.map((s) => thresholdToTopVelocity(s.effectiveThreshold));

    for (let idx = 0; idx < list.length; idx++) {
      const topVel = topVels[idx];
      const velMax = idx === 0 ? 127 : Math.max(1, topVel);
      const nextTopVel = idx + 1 < list.length ? topVels[idx + 1] : 0;
      const velMin = idx + 1 < list.length ? Math.min(velMax, nextTopVel + 1) : 0;
      list[idx].velMax = velMax;
      list[idx].velMin = velMin;
    }
  }

  const coveredRoots = Array.from(strokesByRoot.keys()).sort((a, b) => a - b);

  return {
    generation,
    streamVersion,
    libraryVersion,
    isV6,
    bodyStart,
    bodyEnd,
    channels,
    strokeCount,
    name,
    variant,
    longName,
    description,
    libGainTenths,
    keyMap,
    fineTuneCents,
    roots,
    strokes,
    strokesByRoot,
    coveredRoots,
  };
}

export function decodeNpnoStroke(
  fileBytes: Uint8Array,
  index: NpnoIndex,
  strokeIndex: number,
  sliceBaseOffset = 0
): NpnoDecodedPcm {
  const stroke = index.strokes[strokeIndex];
  if (!stroke) {
    throw new Error(`Stroke #${strokeIndex} não encontrado no índice .npno.`);
  }

  const channels = index.channels;
  const totalFrames = stroke.frames;
  const pcmLeft = new Float32Array(totalFrames);
  const pcmRight = channels === 2 ? new Float32Array(totalFrames) : undefined;

  if (totalFrames === 0 || stroke.blocks === 0) {
    return {
      channels,
      sampleRate: NORD_SAMPLE_RATE,
      frames: totalFrames,
      pcmLeft,
      pcmRight,
    };
  }

  const blockBytes = NPNO_BLOCK_WORDS * 2 * channels;
  const baseOffset = index.bodyStart + stroke.audioOffsetInBody - sliceBaseOffset;
  const history = [new Int32Array(4), new Int32Array(4)];
  for (let c = 0; c < channels; c++) {
    for (let j = 0; j < 4; j++) {
      history[c][j] = stroke.seeds[c][3 - j];
    }
  }

  const maxBlockFrames = 8 * (blockBytes - 2) + 8;
  const blockBuf = getScratchBlockBufs(maxBlockFrames);

  let emitted = 0;

  for (let b = 0; b < stroke.blocks && emitted < totalFrames; b++) {
    const rawOffset = baseOffset + b * blockBytes;
    if (rawOffset < 0 || rawOffset + 2 > fileBytes.length) break;

    const headerWord = be16(fileBytes, rawOffset);
    const headerByte = headerWord & 0xff;
    const width = headerByte & 0x1f;
    const order = headerByte >> 5;
    if (headerByte >= 0xa0 || order === 0 || order > MAX_ORDER || width === 0 || width > 16) break;

    const blockFrames = Math.floor((8 * (blockBytes - 2)) / (width * channels));
    const owned = Math.max(0, blockFrames - NPNO_OVERLAP);
    if (owned <= 0) break;

    const blockLimit = Math.min(fileBytes.length, rawOffset + blockBytes);
    let bytePos = rawOffset + 2;
    let bitBuf = 0;
    let bitsInBuf = 0;
    const widthMask = (1 << width) - 1;
    const signBit = 1 << (width - 1);
    const signSub = 1 << width;

    for (let f = 0; f < blockFrames; f++) {
      for (let c = 0; c < channels; c++) {
        while (bitsInBuf < width) {
          const nextWord = bytePos + 1 < blockLimit ? be16(fileBytes, bytePos) : 0;
          bytePos += 2;
          bitBuf = (bitBuf | (nextWord << bitsInBuf)) >>> 0;
          bitsInBuf += 16;
        }
        const u = (bitBuf & widthMask) >>> 0;
        bitBuf >>>= width;
        bitsInBuf -= width;

        const residual = (u & signBit) !== 0 ? u - signSub : u;

        const h = history[c];
        let pred = 0;
        if (order === 1) {
          pred = h[0];
        } else if (order === 2) {
          pred = 2 * h[0] - h[1];
        } else if (order === 3) {
          pred = 3 * h[0] - 3 * h[1] + h[2];
        } else if (order === 4) {
          pred = 4 * h[0] - 6 * h[1] + 4 * h[2] - h[3];
        }

        const sample = (pred + residual) | 0;
        h[3] = h[2];
        h[2] = h[1];
        h[1] = h[0];
        h[0] = sample;

        blockBuf[c][f] = sample;
      }
    }

    // Restaurar history antes dos 64 frames de overlap
    for (let c = 0; c < channels; c++) {
      for (let j = 0; j < 4; j++) {
        const idx = owned - 1 - j;
        history[c][j] = idx >= 0 ? blockBuf[c][idx] : 0;
      }
    }

    const toEmit = Math.min(owned, totalFrames - emitted);
    for (let f = 0; f < toEmit; f++) {
      const sL = blockBuf[0][f];
      const clampedL = sL < -32768 ? -32768 : sL > 32767 ? 32767 : sL;
      pcmLeft[emitted + f] = clampedL / 32768;

      if (pcmRight) {
        const sR = blockBuf[1][f];
        const clampedR = sR < -32768 ? -32768 : sR > 32767 ? 32767 : sR;
        pcmRight[emitted + f] = clampedR / 32768;
      }
    }
    emitted += toEmit;
  }

  return {
    channels,
    sampleRate: NORD_SAMPLE_RATE,
    frames: totalFrames,
    pcmLeft,
    pcmRight,
  };
}

export function createAudioBufferFromNpnoPcm(
  ctx: BaseAudioContext,
  pcm: NpnoDecodedPcm
): AudioBuffer {
  const frameLen = Math.max(1, pcm.frames);
  const buffer = ctx.createBuffer(pcm.channels, frameLen, pcm.sampleRate);
  buffer.getChannelData(0).set(pcm.pcmLeft);
  if (pcm.channels === 2 && pcm.pcmRight) {
    buffer.getChannelData(1).set(pcm.pcmRight);
  }
  return buffer;
}

export function resolveNpnoRootForMidi(index: NpnoIndex, midiNote: number): number | null {
  const clampedMidi = Math.max(0, Math.min(127, Math.round(midiNote)));
  const direct = index.keyMap[clampedMidi];
  if (direct !== 0xff && index.strokesByRoot.has(direct)) {
    return direct;
  }
  let bestRoot: number | null = null;
  let bestDist = Infinity;
  for (const r of index.coveredRoots) {
    const dist = Math.abs(r - clampedMidi);
    if (dist < bestDist) {
      bestDist = dist;
      bestRoot = r;
    }
  }
  return bestRoot;
}

export function pickNpnoStrokeForNote(
  index: NpnoIndex,
  midiNote: number,
  midiVelocity: number
): { rootMidi: number; stroke: NpnoStrokeMeta; fineTuneCents: number } | null {
  const clampedMidi = Math.max(0, Math.min(127, Math.round(midiNote)));
  const vel = Math.max(1, Math.min(127, Math.round(midiVelocity)));
  const rootMidi = resolveNpnoRootForMidi(index, clampedMidi);
  if (rootMidi === null) return null;

  const list = index.strokesByRoot.get(rootMidi);
  if (!list || list.length === 0) return null;

  let chosen = list.find((s) => vel >= s.velMin && vel <= s.velMax);
  if (!chosen) {
    let bestDiff = Infinity;
    for (const s of list) {
      const midVel = (s.velMin + s.velMax) * 0.5;
      const diff = Math.abs(vel - midVel);
      if (diff < bestDiff) {
        bestDiff = diff;
        chosen = s;
      }
    }
  }
  if (!chosen) chosen = list[0];

  return {
    rootMidi,
    stroke: chosen,
    fineTuneCents: index.fineTuneCents[clampedMidi] ?? 0,
  };
}

export function createNpnoRuntimeBank(buffer: ArrayBuffer): NpnoRuntimeBank {
  const fileBytes = new Uint8Array(buffer);
  const index = parseNpnoIndex(buffer);
  return {
    fileBytes,
    fileSizeBytes: fileBytes.byteLength,
    isStreamed: false,
    index,
    decodedStrokes: new Map<number, CachedRegion>(),
    pendingDecodes: new Map<number, Promise<CachedRegion>>(),
  };
}

export async function createStreamedNpnoRuntimeBank(file: File): Promise<NpnoRuntimeBank> {
  const probeBytes = await readFileSlice(file, 0, Math.min(file.size, 0x1000));
  if (probeBytes.length < 0x800) {
    throw new Error('Arquivo .npno muito pequeno ou truncado.');
  }
  const magic = readAsciiRange(probeBytes, 0, 4);
  if (magic !== 'CBIN') {
    throw new Error(`Assinatura CBIN inválida ("${magic || 'desconhecida'}").`);
  }
  const generation = le32(probeBytes, 0x04);
  if (generation !== 0 && generation !== 1) {
    throw new Error(`Geração CBIN não suportada: ${generation} (esperado 0 ou 1).`);
  }
  const bodyStart = generation === 0 ? 0x18 : 0x2c;
  const strokeCount = be16(probeBytes, bodyStart + 0x620);
  const dirEnd = Math.min(file.size, bodyStart + 0x732 + strokeCount * 118 + 64);
  const headerSlice = await readFileSlice(file, 0, dirEnd);
  const headerBuf = headerSlice.buffer.slice(
    headerSlice.byteOffset,
    headerSlice.byteOffset + headerSlice.byteLength
  ) as ArrayBuffer;
  const index = parseNpnoIndex(headerBuf, file.size);
  return {
    fileBytes: null,
    sourceFile: file,
    fileSizeBytes: file.size,
    isStreamed: true,
    index,
    decodedStrokes: new Map<number, CachedRegion>(),
    pendingDecodes: new Map<number, Promise<CachedRegion>>(),
  };
}

function estimateRegionBytes(region: CachedRegion): number {
  if (region.buffer) {
    return Math.max(4096, region.buffer.length * region.buffer.numberOfChannels * 4);
  }
  if (region.pcm) {
    return Math.max(4096, region.pcm.frames * region.pcm.channels * 4);
  }
  return 0;
}

function storeDecodedStrokeRegion(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  region: CachedRegion
) {
  const prev = bank.decodedStrokes.get(strokeIndex);
  let total = bank.decodedBytesTotal ?? 0;
  if (prev) {
    total = Math.max(0, total - estimateRegionBytes(prev));
    bank.decodedStrokes.delete(strokeIndex);
  }
  bank.decodedStrokes.set(strokeIndex, region);
  total += estimateRegionBytes(region);

  while (
    (bank.decodedStrokes.size > MAX_DECODED_NPNO_STROKES || total > MAX_DECODED_NPNO_BYTES) &&
    bank.decodedStrokes.size > 10
  ) {
    const oldestKey = bank.decodedStrokes.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = bank.decodedStrokes.get(oldestKey);
    bank.decodedStrokes.delete(oldestKey);
    if (oldestVal) {
      total = Math.max(0, total - estimateRegionBytes(oldestVal));
    }
  }
  bank.decodedBytesTotal = total;
}

export function getCachedNpnoStroke(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): CachedRegion | null {
  const region = bank.decodedStrokes.get(strokeIndex);
  if (!region) return null;
  bank.decodedStrokes.delete(strokeIndex);
  bank.decodedStrokes.set(strokeIndex, region);
  if (ctx && !region.buffer && region.pcm) {
    region.buffer = createAudioBufferFromNpnoPcm(ctx, region.pcm);
    region.pcm = null;
  }
  return region;
}

export function getOrDecodeNpnoStroke(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): CachedRegion | null {
  const cached = getCachedNpnoStroke(bank, strokeIndex, ctx);
  if (cached && (cached.buffer || cached.pcm)) return cached;

  if (!bank.fileBytes) {
    return null;
  }

  const pcm = decodeNpnoStroke(bank.fileBytes, bank.index, strokeIndex);
  const buffer = ctx ? createAudioBufferFromNpnoPcm(ctx, pcm) : null;
  const region: CachedRegion = {
    strokeIndex,
    pcm: buffer ? null : pcm,
    buffer,
  };
  storeDecodedStrokeRegion(bank, strokeIndex, region);
  return region;
}

export async function getOrDecodeNpnoStrokeAsync(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): Promise<CachedRegion | null> {
  const cached = getCachedNpnoStroke(bank, strokeIndex, ctx);
  if (cached && (cached.buffer || cached.pcm)) return cached;

  const stroke = bank.index.strokes[strokeIndex];
  if (!stroke) return null;
  if (!bank.fileBytes && !bank.sourceFile) return null;

  if (!bank.pendingDecodes) {
    bank.pendingDecodes = new Map();
  }
  const pending = bank.pendingDecodes.get(strokeIndex);
  if (pending) return pending;

  const task = (async (): Promise<CachedRegion> => {
    const blockBytes = NPNO_BLOCK_WORDS * 2 * bank.index.channels;
    const startOff = bank.index.bodyStart + stroke.audioOffsetInBody;
    const byteLen = Math.max(blockBytes, stroke.blocks * blockBytes);
    let pcm: NpnoDecodedPcm;
    if (bank.fileBytes) {
      const endOff = Math.min(bank.fileBytes.length, startOff + byteLen);
      const slice = bank.fileBytes.subarray(startOff, endOff);
      pcm = await decodeNpnoSliceOffThread(slice, bank.index, stroke, startOff);
    } else {
      const endOff = Math.min(bank.fileSizeBytes, startOff + byteLen);
      const slice = await readFileSlice(bank.sourceFile!, startOff, endOff);
      pcm = await decodeNpnoSliceOffThread(slice, bank.index, stroke, startOff);
    }
    const buffer = ctx ? createAudioBufferFromNpnoPcm(ctx, pcm) : null;
    const region: CachedRegion = {
      strokeIndex,
      pcm: buffer ? null : pcm,
      buffer,
    };
    storeDecodedStrokeRegion(bank, strokeIndex, region);
    return region;
  })().finally(() => {
    bank.pendingDecodes?.delete(strokeIndex);
  });

  bank.pendingDecodes.set(strokeIndex, task);
  return task;
}

export function findNearestCachedNpnoStroke(
  bank: NpnoRuntimeBank,
  midiNote: number,
  velocity: number,
  ctx?: BaseAudioContext | null
): { region: CachedRegion; rootMidi: number; fineTuneCents: number } | null {
  if (bank.decodedStrokes.size === 0) return null;
  const clampedMidi = Math.max(0, Math.min(127, Math.round(midiNote)));
  const vel = Math.max(1, Math.min(127, Math.round(velocity)));
  const exactRoot = resolveNpnoRootForMidi(bank.index, clampedMidi);

  const tryRoot = (rootMidi: number) => {
    const list = bank.index.strokesByRoot.get(rootMidi);
    if (!list || list.length === 0) return null;
    let bestReg: CachedRegion | null = null;
    let bestDiff = Infinity;
    for (const s of list) {
      const reg = bank.decodedStrokes.get(s.strokeIndex);
      if (!reg || (!reg.buffer && !reg.pcm)) continue;
      const midVel = (s.velMin + s.velMax) * 0.5;
      const diff = vel >= s.velMin && vel <= s.velMax ? 0 : Math.abs(vel - midVel);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestReg = getCachedNpnoStroke(bank, s.strokeIndex, ctx);
        if (diff === 0) break;
      }
    }
    if (!bestReg) return null;
    return {
      region: bestReg,
      rootMidi,
      fineTuneCents: bank.index.fineTuneCents[clampedMidi] ?? 0,
    };
  };

  if (exactRoot !== null) {
    const sameRoot = tryRoot(exactRoot);
    if (sameRoot) return sameRoot;
  }

  // Search nearby covered roots within +/- 7 semitones so fast touch glissandos never stall or go silent
  let bestNearbyRoot: number | null = null;
  let bestRootDist = Infinity;
  for (const r of bank.index.coveredRoots) {
    const d = Math.abs(r - clampedMidi);
    if (d <= 7 && d < bestRootDist) {
      const candidate = tryRoot(r);
      if (candidate) {
        bestRootDist = d;
        bestNearbyRoot = r;
        if (d <= 1) return candidate;
      }
    }
  }
  if (bestNearbyRoot !== null) {
    return tryRoot(bestNearbyRoot);
  }
  return null;
}

export function enqueuePriorityNpnoDecode(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): void {
  if (bank.decodedStrokes.has(strokeIndex) || bank.pendingDecodes?.has(strokeIndex)) return;
  if (!bank.fileBytes && (!bank.isStreamed || !bank.sourceFile)) return;
  if (!bank.priorityQueue) bank.priorityQueue = [];
  const existingIdx = bank.priorityQueue.indexOf(strokeIndex);
  if (existingIdx >= 0) {
    // Move to most-recent end so active notes decode first
    bank.priorityQueue.splice(existingIdx, 1);
  }
  const maxQ = IS_MOBILE_NPNO ? 4 : 6;
  while (bank.priorityQueue.length >= maxQ) {
    bank.priorityQueue.shift();
  }
  bank.priorityQueue.push(strokeIndex);
  if (bank.priorityRunning) return;

  bank.priorityRunning = true;
  const step = () => {
    // Pop LIFO so the finger's latest key decodes first during rapid glissando
    const nextIdx = bank.priorityQueue?.pop();
    if (nextIdx === undefined) {
      bank.priorityRunning = false;
      return;
    }
    void getOrDecodeNpnoStrokeAsync(bank, nextIdx, ctx)
      .catch(() => null)
      .finally(() => {
        setTimeout(step, IS_MOBILE_NPNO ? 6 : 4);
      });
  };
  setTimeout(step, 0);
}

export function enqueueNpnoPrefetch(
  bank: NpnoRuntimeBank,
  strokeIndex: number,
  ctx?: BaseAudioContext | null
): void {
  if (!bank.isStreamed || !bank.sourceFile) return;
  if (bank.decodedStrokes.has(strokeIndex) || bank.pendingDecodes?.has(strokeIndex)) return;
  if (!bank.prefetchQueue) bank.prefetchQueue = [];
  if (bank.prefetchQueue.includes(strokeIndex)) return;
  if (bank.prefetchQueue.length >= 6) {
    bank.prefetchQueue.shift();
  }
  bank.prefetchQueue.push(strokeIndex);
  if (bank.prefetchRunning) return;

  bank.prefetchRunning = true;
  const step = () => {
    const nextIdx = bank.prefetchQueue?.shift();
    if (nextIdx === undefined) {
      bank.prefetchRunning = false;
      return;
    }
    void getOrDecodeNpnoStrokeAsync(bank, nextIdx, ctx)
      .catch(() => null)
      .finally(() => {
        setTimeout(step, 24);
      });
  };
  setTimeout(step, 28);
}

export function scheduleNpnoBackgroundWarm(
  bank: NpnoRuntimeBank,
  ctx?: BaseAudioContext | null
): void {
  if (bank.warmScheduled || !ctx) return;
  bank.warmScheduled = true;

  const seen = new Set<number>();
  const queue: number[] = [];

  // Warm one mid-velocity stroke per sampled root across the full 88-key range first
  for (const rootMidi of bank.index.coveredRoots) {
    const pick = pickNpnoStrokeForNote(bank.index, rootMidi, 88);
    if (!pick) continue;
    const idx = pick.stroke.strokeIndex;
    if (seen.has(idx) || bank.decodedStrokes.has(idx)) continue;
    seen.add(idx);
    queue.push(idx);
    if (queue.length >= (bank.isStreamed ? 30 : 44)) break;
  }

  // On desktop in-memory banks, also prewarm forte velocity strokes
  if (!bank.isStreamed && !IS_MOBILE_NPNO) {
    for (let midi = 36; midi <= 96; midi++) {
      const pick = pickNpnoStrokeForNote(bank.index, midi, 127);
      if (!pick) continue;
      const idx = pick.stroke.strokeIndex;
      if (seen.has(idx) || bank.decodedStrokes.has(idx)) continue;
      seen.add(idx);
      queue.push(idx);
      if (queue.length >= 88) break;
    }
  }

  if (queue.length === 0) return;

  let cursor = 0;
  const tick = () => {
    if (cursor >= queue.length) return;
    // Pause background warming while the user is actively playing notes/glissando
    if (isUserActivelyPlaying()) {
      setTimeout(tick, 180);
      return;
    }
    const strokeIndex = queue[cursor++];
    void getOrDecodeNpnoStrokeAsync(bank, strokeIndex, ctx)
      .catch(() => null)
      .finally(() => {
        setTimeout(tick, IS_MOBILE_NPNO ? 45 : 18);
      });
  };
  setTimeout(tick, IS_MOBILE_NPNO ? 120 : 60);
}

export function prewarmNpnoAnchorStrokes(
  bank: NpnoRuntimeBank,
  ctx?: BaseAudioContext | null
): number {
  if (!bank.fileBytes || IS_MOBILE_NPNO) {
    void prewarmNpnoAnchorStrokesAsync(bank, ctx);
    return 0;
  }
  const seen = new Set<number>();
  const anchors = NPNO_ANCHOR_MIDI_NOTES;
  const velocities = [64, 100, 127];
  let count = 0;
  for (const anchorMidi of anchors) {
    for (const vel of velocities) {
      const pick = pickNpnoStrokeForNote(bank.index, anchorMidi, vel);
      if (!pick) continue;
      if (seen.has(pick.stroke.strokeIndex)) continue;
      seen.add(pick.stroke.strokeIndex);
      getOrDecodeNpnoStroke(bank, pick.stroke.strokeIndex, ctx);
      count++;
    }
  }
  scheduleNpnoBackgroundWarm(bank, ctx);
  return count;
}

export async function prewarmNpnoAnchorStrokesAsync(
  bank: NpnoRuntimeBank,
  ctx?: BaseAudioContext | null
): Promise<number> {
  const seen = new Set<number>();
  const anchors = IS_MOBILE_NPNO ? [60, 72] : NPNO_ANCHOR_MIDI_NOTES;
  const velocities = IS_MOBILE_NPNO ? [88] : [64, 100, 127];
  const strokeIndices: number[] = [];
  for (const anchorMidi of anchors) {
    for (const vel of velocities) {
      const pick = pickNpnoStrokeForNote(bank.index, anchorMidi, vel);
      if (!pick || seen.has(pick.stroke.strokeIndex)) continue;
      seen.add(pick.stroke.strokeIndex);
      strokeIndices.push(pick.stroke.strokeIndex);
    }
  }
  const batchSize = IS_MOBILE_NPNO ? 2 : 3;
  for (let i = 0; i < strokeIndices.length; i += batchSize) {
    const batch = strokeIndices.slice(i, i + batchSize);
    await Promise.all(batch.map((idx) => getOrDecodeNpnoStrokeAsync(bank, idx, ctx).catch(() => null)));
  }
  scheduleNpnoBackgroundWarm(bank, ctx);
  return strokeIndices.length;
}

// ============================================================
// Persistência IndexedDB para arquivos .npno (Nord Piano Library v4/v5/v6)
// ============================================================
const NPNO_IDB_NAME = 'nd_stage4_npno_library_v1';
const NPNO_IDB_STORE = 'npno_banks';

export interface PersistedNpnoRecord {
  id: string; // `${layerId}::${presetId}`
  layerId: string;
  presetId: string;
  fileName: string;
  folderName: string | null;
  active: boolean;
  buffer: ArrayBuffer;
  savedAt: number;
}

function openNpnoIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(NPNO_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(NPNO_IDB_STORE)) {
          const store = db.createObjectStore(NPNO_IDB_STORE, { keyPath: 'id' });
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

export async function saveNpnoChannelRecordsToIdb(
  layerId: string,
  records: Array<Omit<PersistedNpnoRecord, 'id' | 'layerId' | 'savedAt'>>
): Promise<void> {
  const db = await openNpnoIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NPNO_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NPNO_IDB_STORE);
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
            } satisfies PersistedNpnoRecord);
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

export async function updateActiveNpnoInIdb(
  layerId: string,
  activePresetId: string
): Promise<void> {
  const db = await openNpnoIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NPNO_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NPNO_IDB_STORE);
      const idx = store.index('layerId');
      const cursorReq = idx.openCursor(IDBKeyRange.only(layerId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value as PersistedNpnoRecord;
          if (val.active !== (val.presetId === activePresetId)) {
            val.active = val.presetId === activePresetId;
            cursor.update(val);
          }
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

export async function deleteNpnoLayerFromIdb(layerId: string): Promise<void> {
  const db = await openNpnoIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(NPNO_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NPNO_IDB_STORE);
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

export async function loadAllNpnoFromIdb(): Promise<PersistedNpnoRecord[]> {
  const db = await openNpnoIdb();
  if (!db) return [];
  try {
    return await new Promise<PersistedNpnoRecord[]>((resolve) => {
      const tx = db.transaction(NPNO_IDB_STORE, 'readonly');
      const store = tx.objectStore(NPNO_IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as PersistedNpnoRecord[]) ?? []);
      req.onerror = () => resolve([]);
    });
  } finally {
    db.close();
  }
}
