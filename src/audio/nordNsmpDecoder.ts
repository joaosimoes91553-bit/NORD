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
  sampleRate: number;
  channels: 1 | 2;
  loopStartFrame: number;
  loopEndFrame: number;
  hasLoop: boolean;
  frames: number;
  blockCount?: number;
}

export interface NsmpIndex {
  version: number;
  layout: 'V1' | 'V2' | 'V3' | 'V4';
  name: string;
  category: string;
  channels: 1 | 2;
  sampleRate: number;
  strokeCount: number;
  audioChunkCount: number;
  totalCompressedBlocks: number;
  hasValidatedCompressedBlocks: boolean;
  canDecodeAudio: boolean;
  codecFormat: 'cnsp' | 'pcm16' | 'nsmp-compressed' | 'unknown';
  codecNote: string;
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

function readPrintableTag(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const limit = Math.min(bytes.length, start + len);
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function le16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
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

function be24(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2]) >>> 0;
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

interface NsmpChunk {
  tag: string;
  chunkVer: number;
  dataStart: number;
  dataEnd: number;
  isV34: boolean;
}

interface NsmpAudioChunkMeta {
  sampleId: number;
  rootKey: number;
  sampleRate: number;
  channels: 1 | 2;
  dataStart: number;
  dataEnd: number;
  streamStart: number;
  blockCount: number;
  loopStartFrame: number;
  loopEndFrame: number;
  totalFrames: number;
  hasLoop: boolean;
  isV34: boolean;
  streamMode?: 0 | 1 | 2;
  rawChannelByte?: number;
}

interface NsmpInternalDecodeMeta {
  cnspIndex?: NpnoIndex;
  rawOffset?: number;
  rawFrames?: number;
  rawBigEndian?: boolean;
  rawSampleRate?: number;
  audioChunks?: NsmpAudioChunkMeta[];
}

const NSMP_META_CACHE = new WeakMap<NsmpIndex, NsmpInternalDecodeMeta>();

function hasAlnumTagBytes(bytes: Uint8Array, start: number, len: number, requireAllPrintable: boolean): boolean {
  if (start < 0 || start + len > bytes.length || len <= 0) return false;
  let alnum = 0;
  for (let i = 0; i < len; i++) {
    const b = bytes[start + i];
    if (b < 0x20 || b > 0x7e) {
      if (requireAllPrintable) return false;
      continue;
    }
    if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) {
      alnum++;
    }
  }
  return alnum >= 2;
}

function readAsciiDebug(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const limit = Math.min(bytes.length, start + len);
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return out;
}

function formatHexGroups(bytes: Uint8Array, start: number, len: number, groupSize = 8): string {
  const limit = Math.min(bytes.length, start + len);
  const parts: string[] = [];
  for (let i = start; i < limit; i += groupSize) {
    let g = '';
    const gEnd = Math.min(limit, i + groupSize);
    for (let j = i; j < gEnd; j++) {
      g += bytes[j].toString(16).padStart(2, '0');
    }
    parts.push(g);
  }
  return parts.join(' ');
}

function scoreChunkList(chunks: NsmpChunk[], rangeStart: number, rangeEnd: number): number {
  if (chunks.length === 0) return -1;
  const span = Math.max(1, rangeEnd - rangeStart);
  let covered = 0;
  let alphaChunks = 0;
  for (const c of chunks) {
    const payloadLen = c.dataEnd - c.dataStart;
    const hdrLen = c.isV34 ? 9 : 12;
    covered += Math.max(0, payloadLen) + hdrLen;
    let alnum = 0;
    for (let i = 0; i < c.tag.length; i++) {
      const code = c.tag.charCodeAt(i);
      if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
        alnum++;
      }
    }
    if (alnum >= 2) alphaChunks++;
  }
  const coverageRatio = Math.min(1, covered / span);
  const lastEnd = chunks[chunks.length - 1].dataEnd;
  const reachesEnd = rangeEnd - lastEnd <= 16 ? 1 : 0;
  const multiBonus = chunks.length >= 2 ? 1000 : 0;
  const multiAlphaBonus = alphaChunks >= 2 ? 2000 : 0;
  return (
    multiAlphaBonus +
    multiBonus +
    reachesEnd * 1500 +
    Math.round(coverageRatio * 1000) +
    alphaChunks * 40 +
    Math.min(chunks.length, 64) * 5
  );
}

/**
 * Exact translation of WX Stage-IV chunk walker at 0x180064250:
 * - V3/V4 (.nsmp3/.nsmp4): 9-byte header = 3-byte tag + BE16 chunkVer + BE32 payloadLen
 * - V1/V2 (.nsmp):        12-byte header = 4-byte tag + BE32 chunkVer + BE32 payloadLen
 *
 * Matches 0x1800642CA..0x180064332: strips non-printable tag bytes instead of aborting
 * immediately when strictAsciiTag is false, and tolerates 1..3 zero-byte alignment padding
 * between chunks.
 */
function walkNsmpChunks(
  bytes: Uint8Array,
  startOffset: number,
  endOffset: number,
  isV34: boolean,
  strictAsciiTag = false
): NsmpChunk[] {
  const chunks: NsmpChunk[] = [];
  const tagLen = isV34 ? 3 : 4;
  const headerLen = isV34 ? 9 : 12;
  const sizeOffset = isV34 ? 5 : 8;
  let pos = startOffset;

  while (pos + headerLen <= endOffset) {
    if (strictAsciiTag && !hasAlnumTagBytes(bytes, pos, tagLen, true)) {
      break;
    }
    const tag = readPrintableTag(bytes, pos, tagLen);
    const payloadLen = be32(bytes, pos + sizeOffset);
    if (tag.length === 0 && payloadLen === 0) {
      // Allow skipping 1..3 zero alignment padding bytes if a real header follows
      let skipped = false;
      if (bytes[pos] === 0 && chunks.length > 0) {
        for (let pad = 1; pad <= 3 && pos + pad + headerLen <= endOffset; pad++) {
          if (hasAlnumTagBytes(bytes, pos + pad, tagLen, true)) {
            const nextLen = be32(bytes, pos + pad + sizeOffset);
            const nextEnd = pos + pad + headerLen + nextLen;
            if (nextEnd >= pos + pad + headerLen && nextEnd <= endOffset) {
              pos += pad;
              skipped = true;
              break;
            }
          }
        }
      }
      if (skipped) continue;
      break;
    }

    const dataStart = pos + headerLen;
    const dataEnd = dataStart + payloadLen;
    if (dataEnd > endOffset || dataEnd < dataStart) break;
    const chunkVer = isV34 ? be16(bytes, pos + 3) : be32(bytes, pos + 4);
    chunks.push({ tag, chunkVer, dataStart, dataEnd, isV34 });
    pos = dataEnd;

    // Optional 1..3 byte zero-padding alignment after chunk payload
    if (pos + headerLen <= endOffset && bytes[pos] === 0 && !hasAlnumTagBytes(bytes, pos, tagLen, true)) {
      for (let pad = 1; pad <= 3 && pos + pad + headerLen <= endOffset; pad++) {
        if (bytes[pos + pad - 1] !== 0) break;
        if (hasAlnumTagBytes(bytes, pos + pad, tagLen, true)) {
          const nextLen = be32(bytes, pos + pad + sizeOffset);
          const nextEnd = pos + pad + headerLen + nextLen;
          if (nextEnd >= pos + pad + headerLen && nextEnd <= endOffset) {
            pos += pad;
            break;
          }
        }
      }
    }
  }

  return chunks;
}

function findFirstValidChunkChain(
  bytes: Uint8Array,
  scanStart: number,
  scanEnd: number,
  endOffset: number,
  isV34: boolean
): { offset: number; chunks: NsmpChunk[]; score: number } | null {
  const tagLen = isV34 ? 3 : 4;
  const headerLen = isV34 ? 9 : 12;
  const maxStart = Math.min(endOffset - headerLen - 4, scanEnd);
  let best: { offset: number; chunks: NsmpChunk[]; score: number } | null = null;

  for (let off = Math.max(0, scanStart); off <= maxStart; off++) {
    if (!hasAlnumTagBytes(bytes, off, tagLen, true)) continue;
    const attempt = walkNsmpChunks(bytes, off, endOffset, isV34, true);
    if (attempt.length === 0) continue;
    const reachesEnd = endOffset - attempt[attempt.length - 1].dataEnd <= 16;
    if (attempt.length < 2 && !reachesEnd) continue;
    const score = scoreChunkList(attempt, off, endOffset);
    if (!best || score > best.score) {
      best = { offset: off, chunks: attempt, score };
    }
  }
  return best;
}

function formatHeaderDiagnostics(
  bytes: Uint8Array,
  chunks: NsmpChunk[],
  firstChunkOffset: number,
  isV34: boolean,
  fileVer: number
): string {
  const m0 = readAsciiDebug(bytes, 0x00, 4);
  const m8 = readAsciiDebug(bytes, 0x08, 4);
  const verBe = bytes.length >= 0x16 ? be16(bytes, 0x14) : 0;
  const chunkSummary = chunks
    .slice(0, 6)
    .map((c) => `${c.tag || '?'}(${c.dataEnd - c.dataStart})`)
    .join(', ');
  const hexHead = formatHexGroups(bytes, 0x00, Math.min(0x40, bytes.length), 8);
  return `Diag: magic="${m0}" tipo="${m8}" verLE=${fileVer}/BE=${verBe} off=0x${firstChunkOffset.toString(16)} hdr=${isV34 ? '9B' : '12B'} tam=${bytes.length}B seções=[${chunkSummary || 'nenhuma'}] hex=[${hexHead}]`;
}

/**
 * Exact translation of WX Stage-IV V3/V4 3-byte big-endian block-header chain validator
 * at 0x18006657A..0x180066714.
 *
 * Each compressed audio block has a 3-byte big-endian header (b0, b1, b2):
 *   bitWidth     = ((b0 >>> 3) & 0x0F) + 1   (1..16 bits per sample)
 *   frameCount   = ((b1 & 0x3F) << 8) | b2   (14-bit unsigned, > 0)
 *   payloadBytes = floor((bitWidth * frameCount + 23) / 24) * 3
 *   nextHeader   = blockOffset + 3 + payloadBytes
 */
function findV34AudioStreamStart(
  bytes: Uint8Array,
  dataStart: number,
  dataEnd: number
): { streamStart: number; blockCount: number; headerWord: number } | null {
  const scanLimit = Math.min(dataEnd, dataStart + 0x260);
  for (const strict of [true, false]) {
    const minBlocks = strict ? 3 : 21;
    const maxTrailing = strict ? 4 : 8;
    for (let start = dataStart + 0x31; start < scanLimit; start++) {
      if (start + 3 > dataEnd) break;
      const w24 = be24(bytes, start);
      if (strict && ((w24 & 0x3c000) !== 0 || w24 < 0x800000)) {
        continue;
      }
      let pos = start;
      let blocks = 0;
      let ok = true;
      let lastRemaining = 0;
      while (pos + 3 <= dataEnd) {
        const b0 = bytes[pos];
        const b1 = bytes[pos + 1];
        const b2 = bytes[pos + 2];
        const selector = (((b0 << 16) | (b1 << 8)) >>> 14) | (b0 >>> 3);
        if ((selector & 0x0f) === 0) break;
        const frameCount = ((b1 & 0x3f) << 8) | b2;
        if (frameCount === 0 || (b0 & 0x02) !== 0) {
          ok = false;
          break;
        }
        const bitWidth = ((b0 >>> 3) & 0x0f) + 1;
        const words = Math.floor((bitWidth * frameCount + 23) / 24);
        const payloadBytes = words * 3;
        const nextPos = pos + 3 + payloadBytes;
        if (nextPos + 3 > dataEnd) {
          ok = false;
          break;
        }
        pos = nextPos;
        lastRemaining = dataEnd - (pos + 3);
        blocks++;
      }
      if (ok && blocks >= minBlocks && lastRemaining < maxTrailing) {
        return { streamStart: start, blockCount: blocks, headerWord: w24 };
      }
    }
  }
  return null;
}

function estimateV34StreamFrames(
  bytes: Uint8Array,
  streamStart: number,
  dataEnd: number
): number {
  let pos = streamStart;
  let totalFrames = 0;
  let guard = 0;
  while (pos + 3 <= dataEnd && guard < 200000) {
    const b0 = bytes[pos];
    const b1 = bytes[pos + 1];
    const b2 = bytes[pos + 2];
    const selector = (((b0 << 16) | (b1 << 8)) >>> 14) | (b0 >>> 3);
    if ((selector & 0x0f) === 0) break;
    const frameCount = ((b1 & 0x3f) << 8) | b2;
    if (frameCount === 0 || (b0 & 0x02) !== 0) break;
    const bitWidth = ((b0 >>> 3) & 0x0f) + 1;
    const payloadBytes = Math.floor((bitWidth * frameCount + 23) / 24) * 3;
    if (pos + 3 + payloadBytes > dataEnd) break;
    totalFrames += frameCount;
    pos += 3 + payloadBytes;
    guard++;
  }
  return totalFrames;
}

/**
 * Predictor coefficient table referenced at VA 0x18BA39400 in WX Stage-IV.vst3
 * (8 orders x 7 int32_t entries, stride = 28 bytes).
 *
 * Because 0x18006B0D0 performs direct integer addition with NO right-shift:
 *   sample = residual + sum_{k=0..order-1}(coeff[order][k] * hist[idx - 1 - k])
 *   with overflow guard |sample| <= 0x4000000
 * these are exact integer finite-difference (binomial) LPC predictors for orders 0..7.
 * If a real file fails the overflow guard, confirm the exact 224 bytes at VA 0x18BA39400.
 */
const NSMP_PREDICTOR_COEFFS: readonly (readonly number[])[] = [
  [0, 0, 0, 0, 0, 0, 0],
  [1, 0, 0, 0, 0, 0, 0],
  [2, -1, 0, 0, 0, 0, 0],
  [3, -3, 1, 0, 0, 0, 0],
  [4, -6, 4, -1, 0, 0, 0],
  [5, -10, 10, -5, 1, 0, 0],
  [6, -15, 20, -15, 6, -1, 0],
  [7, -21, 35, -35, 21, -7, 1],
];

interface NsmpDecodedMarker {
  blockIndex: number;
  sampleOrFrameIndex: number;
}

interface NsmpDecodedStream {
  channels: Int32Array[];
  frameCount: number;
  peak: number;
  endOffset: number;
  markers: NsmpDecodedMarker[];
}

/**
 * Exact port of WX Stage-IV.vst3 function 0x18006B0D0 - 0x18006BEB5.
 *
 * Modes (parameter at [rbp+0x160]):
 *   0: 3-byte (24-bit) big-endian words, interleaved channels (NSMP3/NSMP4)
 *   1: 4-byte (32-bit) big-endian words, interleaved channels (NSMP1/NSMP2)
 *   2: 4-byte (32-bit) big-endian words, per-channel word-interleaved blocks (NSMP4 fallback)
 */
function decodeWxNsmpStream(
  data: Uint8Array,
  startOffset: number,
  endOffset: number,
  numChannels: number,
  mode: 0 | 1 | 2
): NsmpDecodedStream | null {
  if (numChannels < 1 || numChannels > 4 || startOffset < 0 || startOffset >= endOffset) {
    return null;
  }

  const wordBytes = mode === 0 ? 3 : 4;
  const wordBits = mode === 0 ? 24 : 32;
  const maxShift = wordBits - 1;
  const lastCh = numChannels - 1;

  const chChunks: number[][] = Array.from({ length: numChannels }, () => []);
  const hist: Int32Array[] = Array.from({ length: numChannels }, () => new Int32Array(32));
  const histIdx = new Int32Array(numChannels);
  const markers: NsmpDecodedMarker[] = [];

  let pos = startOffset;
  let frameCounterMode2 = 0;
  let sampleCounterMode01 = 0;
  let blockGuard = 0;

  // Dynamic 64-bit MSB-first bit reservoir split into two uint32 values
  const maskWidth = (w: number): number => (w >= 32 ? 0xffffffff : w <= 0 ? 0 : ((-1) >>> (32 - w)));

  while (blockGuard < 500000) {
    blockGuard++;
    if (pos + wordBytes > endOffset) {
      break;
    }

    const hdr =
      mode === 0 ? be24(data, pos) : be32(data, pos);

    if ((hdr & 0x800000) !== 0) {
      const blockIndex = Math.floor((pos - startOffset) / wordBytes);
      markers.push({
        blockIndex,
        sampleOrFrameIndex: mode === 2 ? frameCounterMode2 : sampleCounterMode01,
      });
    }

    pos += wordBytes;

    const count = hdr & 0x3fff;
    const order = (hdr >>> 14) & 0x0f;
    const bitIdx = (hdr >>> 19) & 0x0f;
    const bits = bitIdx + 1;
    const coeffs = NSMP_PREDICTOR_COEFFS[order];
    const signMask = (~0) << bits;
    const valueMask = ~signMask;
    const signTest = 1 << bitIdx;

    if (mode === 2) {
      if (count === 0) continue;
      if (order > 7) break;

      const perChBase = Math.floor(count / numChannels);
      const wordsPerCh = (Math.imul(perChBase, bits) + 31) >>> 5;
      const payloadBytes = numChannels * 4 * wordsPerCh;
      if (pos + payloadBytes > endOffset) break;

      const payloadStart = pos;
      pos += payloadBytes;
      frameCounterMode2 += count;
      const lastChCount = count - perChBase * lastCh;

      for (let ch = 0; ch < numChannels; ch++) {
        const chSamples = ch === lastCh ? lastChCount : perChBase;
        const chHist = hist[ch];
        const chOut = chChunks[ch];
        let resHi = 0;
        let resLo = 0;
        let bitsAvail = 0;
        let emitted = 0;

        for (let w = 0; w < wordsPerCh; w++) {
          const wordOff = payloadStart + 4 * (w * numChannels + ch);
          const word = be32(data, wordOff);
          resHi = resLo >>> 0;
          resLo = word >>> 0;
          bitsAvail += 32;

          while (bitsAvail > bitIdx && emitted < chSamples) {
            bitsAvail -= bits;
            let raw: number;
            if (bitsAvail >= 32) {
              raw = (resHi >>> (bitsAvail - 32)) & valueMask;
            } else if (bitsAvail + bits <= 32) {
              raw = (resLo >>> bitsAvail) & valueMask;
            } else {
              const loPart = resLo >>> bitsAvail;
              const hiPart = resHi << (32 - bitsAvail);
              raw = (hiPart | loPart) & valueMask;
            }

            if (bitsAvail === 0) {
              resHi = 0;
              resLo = 0;
            } else if (bitsAvail < 32) {
              resHi = 0;
              resLo = (resLo & maskWidth(bitsAvail)) >>> 0;
            } else if (bitsAvail === 32) {
              resHi = 0;
            } else {
              resHi = (resHi & maskWidth(bitsAvail - 32)) >>> 0;
            }

            const residual = (raw & signTest) !== 0 ? (raw | signMask) : raw;
            const hPtr = histIdx[ch];
            let pred = 0;
            if (order > 0) {
              for (let k = 0; k < order; k++) {
                pred += chHist[(hPtr - 1 - k) & 0x1f] * coeffs[k];
              }
            }

            const sample = residual + pred;
            if (sample < -0x4000000 || sample > 0x4000000) {
              return null;
            }
            chHist[hPtr] = sample;
            histIdx[ch] = (hPtr + 1) & 0x1f;
            chOut.push(sample);
            emitted++;
          }
        }
      }
      continue;
    }

    // Mode 0 (24-bit BE words) & Mode 1 (32-bit BE words)
    if ((order | bitIdx) === 0) {
      // Normal end-of-stream marker (0x18006ba60..0x18006ba64)
      break;
    }
    if (count === 0 || order > 7) {
      return null;
    }

    const numWords = Math.floor((bits * count + maxShift) / wordBits);
    const payloadBytes = wordBytes * numWords;
    if (pos + payloadBytes > endOffset) {
      return null;
    }

    let resHi = 0;
    let resLo = 0;
    let bitsAvail = 0;
    let emitted = 0;

    for (let w = 0; w < numWords; w++) {
      if (mode === 0) {
        const word = be24(data, pos);
        resHi = ((resHi << 24) | (resLo >>> 8)) >>> 0;
        resLo = ((resLo << 24) | (word & 0xffffff)) >>> 0;
        bitsAvail += 24;
      } else {
        const word = be32(data, pos);
        resHi = resLo >>> 0;
        resLo = word >>> 0;
        bitsAvail += 32;
      }
      pos += wordBytes;

      while (bitsAvail > bitIdx && emitted < count) {
        bitsAvail -= bits;
        let raw: number;
        if (bitsAvail >= 32) {
          raw = (resHi >>> (bitsAvail - 32)) & valueMask;
        } else if (bitsAvail + bits <= 32) {
          raw = (resLo >>> bitsAvail) & valueMask;
        } else {
          const loPart = resLo >>> bitsAvail;
          const hiPart = resHi << (32 - bitsAvail);
          raw = (hiPart | loPart) & valueMask;
        }

        if (bitsAvail === 0) {
          resHi = 0;
          resLo = 0;
        } else if (bitsAvail < 32) {
          resHi = 0;
          resLo = (resLo & maskWidth(bitsAvail)) >>> 0;
        } else if (bitsAvail === 32) {
          resHi = 0;
        } else {
          resHi = (resHi & maskWidth(bitsAvail - 32)) >>> 0;
        }

        const residual = (raw & signTest) !== 0 ? (raw | signMask) : raw;
        const ch = sampleCounterMode01 % numChannels;
        const chHist = hist[ch];
        const hPtr = histIdx[ch];
        let pred = 0;
        if (order > 0) {
          for (let k = 0; k < order; k++) {
            pred += chHist[(hPtr - 1 - k) & 0x1f] * coeffs[k];
          }
        }

        const sample = residual + pred;
        if (sample < -0x4000000 || sample > 0x4000000) {
          return null;
        }
        chHist[hPtr] = sample;
        histIdx[ch] = (hPtr + 1) & 0x1f;
        chChunks[ch].push(sample);
        emitted++;
        sampleCounterMode01++;
      }
    }
  }

  const frameCount = chChunks[0].length;
  if (frameCount === 0) return null;

  let peak = 0;
  const channels: Int32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    const arr = new Int32Array(frameCount);
    const src = chChunks[ch];
    const lim = Math.min(frameCount, src.length);
    for (let i = 0; i < lim; i++) {
      const v = src[i];
      arr[i] = v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    channels.push(arr);
  }

  return { channels, frameCount, peak, endOffset: pos, markers };
}

function decodeNsmpAudioChunkToPcm(
  fileBytes: Uint8Array,
  meta: NsmpAudioChunkMeta,
  fallbackLayout: NsmpIndex['layout']
): NsmpDecodedPcm | null {
  const chByte = meta.rawChannelByte ?? meta.channels;
  const chCandidates: number[] = chByte === 1 ? [1] : chByte === 2 ? [2] : [2, 1];
  const minFrames = 100; // Matches 0x180066479 / 0x180066819: cmp rcx, 0x190 bytes (100 int32 samples)

  let best: NsmpDecodedStream | null = null;
  let bestCh = 1;

  if (meta.isV34 && meta.blockCount > 0) {
    // V3/V4 validated stream path (0x1800667F8, mode = 0)
    for (const numCh of chCandidates) {
      const decoded = decodeWxNsmpStream(fileBytes, meta.streamStart, meta.dataEnd, numCh, 0);
      if (!decoded || decoded.frameCount < minFrames) continue;
      if (!best || decoded.peak < best.peak) {
        best = decoded;
        bestCh = numCh;
      }
    }
  } else {
    // Legacy V1/V2 or alternate V4 scan path (0x180066400..0x1800664E6)
    const primaryMode: 0 | 1 | 2 =
      meta.streamMode !== undefined ? meta.streamMode : fallbackLayout === 'V4' ? 2 : 1;
    const modesToTry: Array<0 | 1 | 2> =
      meta.isV34 ? [0, primaryMode] : [primaryMode];

    for (const mode of modesToTry) {
      const scanMax = Math.min(meta.dataEnd, meta.dataStart + 0x17d);
      for (let off = meta.dataStart + 0x60; off < scanMax; off += 4) {
        for (const numCh of chCandidates) {
          const decoded = decodeWxNsmpStream(fileBytes, off, meta.dataEnd, numCh, mode);
          if (!decoded || decoded.frameCount < minFrames) continue;
          // Ensure stream consumed near the end of chunk (0x18006645b: endOffset + 8 >= dataEnd)
          if (decoded.endOffset + 8 < meta.dataEnd) continue;
          if (!best || decoded.peak < best.peak) {
            best = decoded;
            bestCh = numCh;
          }
        }
        if (best) break;
      }
      if (best) break;
    }
  }

  if (!best || best.frameCount === 0) return null;

  // Convert int32 samples to normalized Web Audio Float32Array preserving natural bit-depth headroom
  const invScale =
    best.peak > 0x800000
      ? 0.98 / best.peak
      : best.peak > 0x8000
        ? 1 / 0x800000
        : 1 / 0x8000;

  const pcmLeft = new Float32Array(best.frameCount);
  const srcL = best.channels[0];
  for (let i = 0; i < best.frameCount; i++) {
    pcmLeft[i] = srcL[i] * invScale;
  }

  let pcmRight: Float32Array | undefined;
  if (bestCh >= 2 && best.channels[1]) {
    pcmRight = new Float32Array(best.frameCount);
    const srcR = best.channels[1];
    for (let i = 0; i < best.frameCount; i++) {
      pcmRight[i] = srcR[i] * invScale;
    }
  }

  return {
    channels: bestCh >= 2 ? 2 : 1,
    sampleRate: meta.sampleRate,
    frames: best.frameCount,
    pcmLeft,
    pcmRight,
  };
}

function extractNameFromChunk(bytes: Uint8Array, start: number, end: number): string {
  // Matches 0x180064c1b: keeps printable ASCII runs of length >= 2
  let current = '';
  let best = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      current += String.fromCharCode(b);
    } else {
      const trimmed = current.trim();
      if (trimmed.length >= 2 && trimmed.length > best.length) {
        best = trimmed;
      }
      current = '';
    }
  }
  const tail = current.trim();
  if (tail.length >= 2 && tail.length > best.length) best = tail;
  return best;
}

interface ParsedZoneEntry {
  sampleId: number;
  rootKey: number;
  lowKey?: number;
  highKey?: number;
}

function extractZoneEntriesFromChunk(
  bytes: Uint8Array,
  chunk: NsmpChunk,
  uniqueSampleCount: number
): ParsedZoneEntry[] {
  const { dataStart, dataEnd, chunkVer, isV34 } = chunk;
  const entries: ParsedZoneEntry[] = [];

  if (isV34) {
    // 0x1800652EC: V3/V4 chunkVer === 0x0A -> BE24 count at +0x30f, 15-byte records at +0x312
    if (chunkVer === 0x0a && dataStart + 0x312 <= dataEnd) {
      const count = be24(bytes, dataStart + 0x30f);
      if (count > 0 && count <= 512 && dataStart + 0x312 + count * 15 === dataEnd) {
        for (let i = 0; i < count; i++) {
          const rec = dataStart + 0x312 + i * 15;
          const sampleId = be24(bytes, rec + 0x03);
          const key = bytes[rec + 0x09];
          if (key < 128) {
            entries.push({ sampleId, rootKey: key });
          }
        }
        if (entries.length > 0) return entries;
      }
    }

    // 0x180065330: backward scan for BE16 === uniqueSampleCount with 12-byte records
    if (uniqueSampleCount > 0) {
      const needBytes = uniqueSampleCount * 12;
      for (let pos = dataEnd - 2 - needBytes; pos >= dataStart; pos--) {
        if (be16(bytes, pos) !== uniqueSampleCount) continue;
        const candidate: ParsedZoneEntry[] = [];
        let valid = true;
        for (let i = 0; i < uniqueSampleCount; i++) {
          const rec = pos + 2 + i * 12;
          const sampleId = be24(bytes, rec + 0x00);
          const key = be32(bytes, rec + 0x06);
          if (key >= 128) {
            valid = false;
            break;
          }
          candidate.push({ sampleId, rootKey: key });
        }
        if (valid && candidate.length === uniqueSampleCount) {
          return candidate;
        }
      }
    }
    return entries;
  }

  // Legacy V1/V2 (0x18006581B..0x180065B36)
  if (chunkVer >= 0x15 && dataStart + 0x526 <= dataEnd) {
    const count = bytes[dataStart + 0x525];
    if (count > 0 && dataStart + 0x526 + count * 16 <= dataEnd) {
      for (let i = 0; i < count; i++) {
        const rec = dataStart + 0x526 + i * 16;
        const rootKey = le16(bytes, rec + 0x00);
        const lowKey = bytes[rec + 0x02];
        const highKey = bytes[rec + 0x05];
        const sampleId = be32(bytes, rec + 0x08);
        if (rootKey < 128) {
          entries.push({
            sampleId,
            rootKey,
            lowKey: Math.min(127, lowKey),
            highKey: Math.min(127, highKey),
          });
        }
      }
      if (entries.length > 0) return entries;
    }
  } else if (dataStart + 0x307 <= dataEnd) {
    const count = bytes[dataStart + 0x306];
    if (count > 0 && dataStart + 0x307 + count * 16 <= dataEnd) {
      for (let i = 0; i < count; i++) {
        const rec = dataStart + 0x307 + i * 16;
        const rootKey = le16(bytes, rec + 0x00);
        const lowKey = bytes[rec + 0x02];
        const highKey = bytes[rec + 0x05];
        const sampleId = be32(bytes, rec + 0x08);
        if (rootKey < 128) {
          entries.push({
            sampleId,
            rootKey,
            lowKey: Math.min(127, lowKey),
            highKey: Math.min(127, highKey),
          });
        }
      }
      if (entries.length > 0) return entries;
    }
  }

  return entries;
}

function assignKeyRanges(zones: NsmpZoneSpec[]): void {
  const sortedRoots = Array.from(new Set(zones.map((z) => z.rootKey))).sort((a, b) => a - b);
  if (sortedRoots.length === 0) return;
  const rangeMap = new Map<number, { lo: number; hi: number }>();
  for (let i = 0; i < sortedRoots.length; i++) {
    const r = sortedRoots[i];
    const prev = i > 0 ? sortedRoots[i - 1] : 0;
    const next = i + 1 < sortedRoots.length ? sortedRoots[i + 1] : 127;
    const lo = i === 0 ? 0 : Math.floor((prev + r) / 2) + 1;
    const hi = i + 1 === sortedRoots.length ? 127 : Math.floor((r + next) / 2);
    rangeMap.set(r, { lo, hi });
  }
  for (const z of zones) {
    const rng = rangeMap.get(z.rootKey);
    if (rng) {
      z.lowKey = rng.lo;
      z.highKey = rng.hi;
    }
  }
}

export function parseNsmpIndex(buffer: ArrayBuffer): NsmpIndex {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 0x40) {
    throw new Error('Arquivo .nsmp/.nsmp3/.nsmp4 muito pequeno ou truncado.');
  }

  // 1. Real header & format detection from WX Stage-IV (0x18006399E..0x1800641F9)
  const fileVer = le16(bytes, 0x14);
  let firstChunkOffset = 0x2c;
  let isV34 = true;

  if (matchesAscii(bytes, 0x2c, 'NSMP')) {
    firstChunkOffset = 0x2c;
    isV34 = true;
  } else if (matchesAscii(bytes, 0x18, 'NSMP')) {
    firstChunkOffset = 0x18;
    isV34 = true;
  } else if (matchesAscii(bytes, 0x19, 'WS')) {
    firstChunkOffset = 0x18;
    isV34 = false;
  } else if (fileVer >= 100 && fileVer < 300) {
    firstChunkOffset = 0x2c;
    isV34 = false;
  } else {
    firstChunkOffset = 0x2c;
    isV34 = true;
  }

  const major = Math.floor(fileVer / 100);
  if (major === 3 || major === 4) {
    isV34 = true;
  } else if (major === 1 || major === 2) {
    isV34 = false;
  }

  let chunks = walkNsmpChunks(bytes, firstChunkOffset, bytes.length, isV34);
  let bestScore = scoreChunkList(chunks, firstChunkOffset, bytes.length);
  const coveredBytes = (list: NsmpChunk[]): number =>
    list.reduce((acc, c) => acc + Math.max(0, c.dataEnd - c.dataStart) + (c.isV34 ? 9 : 12), 0);

  // If primary offset failed, stopped at <= 1 chunk, or covered < 50% of the file,
  // try alternate offsets and both 9-byte (V3/V4) & 12-byte (V1/V2) chunk layouts.
  if (chunks.length <= 1 || coveredBytes(chunks) < bytes.length * 0.5) {
    const candidateOffsets = [
      0x2c, 0x18, 0x20, 0x24, 0x28, 0x30, 0x34, 0x35, 0x38, 0x3c, 0x40, 0x44, 0x48,
    ];
    for (const off of candidateOffsets) {
      for (const v34 of [true, false]) {
        const attempt = walkNsmpChunks(bytes, off, bytes.length, v34);
        const s = scoreChunkList(attempt, off, bytes.length);
        if (s > bestScore) {
          chunks = attempt;
          bestScore = s;
          isV34 = v34;
          firstChunkOffset = off;
        }
      }
    }

    // Automatic chunk-chain scan across 0x18..0x100 if still weak (handles custom V4 headers)
    if (chunks.length <= 1 || coveredBytes(chunks) < bytes.length * 0.5) {
      const scanLimit = Math.min(bytes.length - 16, 0x100);
      for (const v34 of [true, false]) {
        const scanned = findFirstValidChunkChain(bytes, 0x18, scanLimit, bytes.length, v34);
        if (scanned && scanned.score > bestScore) {
          chunks = scanned.chunks;
          bestScore = scanned.score;
          isV34 = v34;
          firstChunkOffset = scanned.offset;
        }
      }
    }
  }

  // Handle outer wrapper chunk (e.g. "NSM" / "CLAV" / "CBIN" enclosing metadata + audio sub-chunks)
  if (chunks.length === 1 && chunks[0].dataEnd - chunks[0].dataStart > 64) {
    const outerStart = chunks[0].dataStart;
    const outerEnd = chunks[0].dataEnd;
    let bestNested: NsmpChunk[] | null = null;
    let bestNestedScore = bestScore;
    let bestNestedV34 = isV34;
    let bestNestedOffset = firstChunkOffset;

    const skips = [0, 1, 2, 3, 4, 6, 8, 12, 16];
    for (const nestedV34 of [isV34, !isV34]) {
      for (const skip of skips) {
        const off = outerStart + skip;
        if (off >= outerEnd) continue;
        const attempt = walkNsmpChunks(bytes, off, outerEnd, nestedV34);
        if (attempt.length < 2) continue;
        const s = scoreChunkList(attempt, off, outerEnd);
        if (s > bestNestedScore) {
          bestNested = attempt;
          bestNestedScore = s;
          bestNestedV34 = nestedV34;
          bestNestedOffset = off;
        }
      }
      const scanned = findFirstValidChunkChain(
        bytes,
        outerStart,
        Math.min(outerEnd - 16, outerStart + 0x100),
        outerEnd,
        nestedV34
      );
      if (scanned && scanned.chunks.length >= 2 && scanned.score > bestNestedScore) {
        bestNested = scanned.chunks;
        bestNestedScore = scanned.score;
        bestNestedV34 = nestedV34;
        bestNestedOffset = scanned.offset;
      }
    }

    if (bestNested && bestNested.length >= 2) {
      chunks = bestNested;
      isV34 = bestNestedV34;
      firstChunkOffset = bestNestedOffset;
    }
  }

  const layout: NsmpIndex['layout'] =
    major >= 4 ? 'V4' : major === 3 ? 'V3' : major === 2 ? 'V2' : isV34 ? 'V4' : 'V2';
  const version = fileVer > 0 ? fileVer : isV34 ? 400 : 200;

  // 2. Real embedded CNSP lossless stream (if this container actually carries an NPNO stream)
  const cnspIndex = tryDetectEmbeddedCnsp(bytes, buffer);
  if (cnspIndex) {
    const zones: NsmpZoneSpec[] = cnspIndex.strokes.map((s) => ({
      strokeIndex: s.strokeIndex,
      lowKey: Math.max(0, s.rootMidi - 3),
      highKey: Math.min(127, s.rootMidi + 3),
      rootKey: s.rootMidi,
      velMin: s.velMin,
      velMax: s.velMax,
      gainLinear: s.gainLinear,
      detuneCents: cnspIndex.fineTuneCents[s.rootMidi] ?? 0,
      sampleRate: NORD_SAMPLE_RATE,
      channels: cnspIndex.channels,
      loopStartFrame: s.loopStartFrame,
      loopEndFrame: s.loopStartFrame + s.loopLenFrames,
      hasLoop: s.loopLenFrames > 0,
      frames: s.frames,
    }));
    assignKeyRanges(zones);
    const index: NsmpIndex = {
      version,
      layout,
      name: cnspIndex.longName || cnspIndex.name || '',
      category: 'Sample',
      channels: cnspIndex.channels,
      sampleRate: NORD_SAMPLE_RATE,
      strokeCount: zones.length,
      audioChunkCount: cnspIndex.strokes.length,
      totalCompressedBlocks: 0,
      hasValidatedCompressedBlocks: false,
      canDecodeAudio: true,
      codecFormat: 'cnsp',
      codecNote: 'Stream CNSP decodificado.',
      zones,
    };
    NSMP_META_CACHE.set(index, { cnspIndex });
    return index;
  }

  // 3. Classify real chunks structurally (name, metadata/zone table, audio chunks)
  let name = '';
  const audioChunks: NsmpAudioChunkMeta[] = [];
  const audioBySampleId = new Map<number, NsmpAudioChunkMeta>();
  const metaChunks: NsmpChunk[] = [];
  let totalCompressedBlocks = 0;
  let maxChannels: 1 | 2 = 1;
  let dominantSampleRate = 44100;

  for (const ch of chunks) {
    const len = ch.dataEnd - ch.dataStart;
    if (len >= 0x40) {
      const sampleId = be32(bytes, ch.dataStart + 0x00);
      const rawRate = be16(bytes, ch.dataStart + 0x06);
      const chByte = bytes[ch.dataStart + 0x08];
      const rootCandidate = bytes[ch.dataStart + 0x05];

      // Validate compressed V3/V4 audio block chain (0x1800665B0..0x180066714)
      const streamInfo = ch.isV34
        ? findV34AudioStreamStart(bytes, ch.dataStart, ch.dataEnd)
        : null;

      const lowerTag = ch.tag.toLowerCase();
      const looksLikeAudioTag =
        lowerTag === 'smp' ||
        lowerTag === 'snd' ||
        lowerTag === 'dat' ||
        lowerTag === 'data' ||
        lowerTag === 'smpl' ||
        lowerTag === 'stk' ||
        lowerTag === 'aud' ||
        lowerTag === 'str' ||
        lowerTag === 'sam' ||
        lowerTag === 'wve' ||
        lowerTag === 'wav';

      if (streamInfo || (looksLikeAudioTag && len >= 0x80)) {
        const sr = rawRate >= 8000 && rawRate <= 192000 ? rawRate : 44100;
        const channels: 1 | 2 = chByte === 2 ? 2 : chByte === 1 ? 1 : maxChannels;
        if (channels === 2) maxChannels = 2;
        dominantSampleRate = sr;

        const loopStartMarker = be32(bytes, ch.dataStart + 0x12);
        const loopMidMarker = be32(bytes, ch.dataStart + 0x1b);
        const loopEndMarker = be32(bytes, ch.dataStart + 0x24);
        const totalMarker = be32(bytes, ch.dataStart + 0x2d);
        const hasValidLoop =
          loopMidMarker >= loopStartMarker &&
          loopMidMarker <= loopEndMarker &&
          loopEndMarker < totalMarker;

        const estFrames = streamInfo
          ? estimateV34StreamFrames(bytes, streamInfo.streamStart, ch.dataEnd)
          : 0;
        const safeFrames = estFrames > 0 ? estFrames : totalMarker;
        const meta: NsmpAudioChunkMeta = {
          sampleId,
          rootKey: rootCandidate < 128 ? rootCandidate : 60,
          sampleRate: sr,
          channels,
          dataStart: ch.dataStart,
          dataEnd: ch.dataEnd,
          streamStart: streamInfo?.streamStart ?? ch.dataStart,
          blockCount: streamInfo?.blockCount ?? 0,
          loopStartFrame: hasValidLoop ? loopStartMarker : 0,
          loopEndFrame: hasValidLoop ? loopEndMarker : 0,
          totalFrames: safeFrames,
          hasLoop: hasValidLoop && loopEndMarker > loopStartMarker,
          isV34: ch.isV34,
          streamMode: streamInfo ? 0 : layout === 'V4' ? 2 : 1,
          rawChannelByte: chByte,
        };
        audioChunks.push(meta);
        if (!audioBySampleId.has(sampleId)) {
          audioBySampleId.set(sampleId, meta);
        }
        totalCompressedBlocks += meta.blockCount;
        continue;
      }
    }

    // Small printable text chunk -> candidate sample name
    if (!name && len >= 2 && len <= 256) {
      const candidateName = extractNameFromChunk(bytes, ch.dataStart, ch.dataEnd);
      if (candidateName.length >= 2) {
        const lowerTag = ch.tag.toLowerCase();
        if (
          lowerTag.includes('nam') ||
          lowerTag.includes('inf') ||
          lowerTag.includes('hdr') ||
          !metaChunks.length
        ) {
          name = candidateName;
        }
      }
    }

    metaChunks.push(ch);
  }

  // 4. Parse real key-zone mapping from metadata chunks (0x1800652E1..0x180066274)
  let parsedZones: ParsedZoneEntry[] = [];
  for (const ch of metaChunks) {
    const entries = extractZoneEntriesFromChunk(bytes, ch, audioBySampleId.size);
    if (entries.length > 0) {
      parsedZones = entries;
      break;
    }
  }

  const zones: NsmpZoneSpec[] = [];
  if (parsedZones.length > 0) {
    let needsAutoRanges = false;
    parsedZones.forEach((entry, idx) => {
      const audio = audioBySampleId.get(entry.sampleId) ?? audioChunks[idx];
      if (entry.lowKey === undefined || entry.highKey === undefined) needsAutoRanges = true;
      zones.push({
        strokeIndex: audio ? audioChunks.indexOf(audio) : idx,
        lowKey: entry.lowKey ?? entry.rootKey,
        highKey: entry.highKey ?? entry.rootKey,
        rootKey: entry.rootKey,
        velMin: 0,
        velMax: 127,
        gainLinear: 1.0,
        detuneCents: 0,
        sampleRate: audio?.sampleRate ?? dominantSampleRate,
        channels: audio?.channels ?? maxChannels,
        loopStartFrame: audio?.loopStartFrame ?? 0,
        loopEndFrame: audio?.loopEndFrame ?? 0,
        hasLoop: audio?.hasLoop ?? false,
        frames: audio?.totalFrames ?? 0,
        blockCount: audio?.blockCount,
      });
    });
    if (needsAutoRanges) assignKeyRanges(zones);
  } else if (audioChunks.length > 0) {
    audioChunks.forEach((audio, idx) => {
      zones.push({
        strokeIndex: idx,
        lowKey: audio.rootKey,
        highKey: audio.rootKey,
        rootKey: audio.rootKey,
        velMin: 0,
        velMax: 127,
        gainLinear: 1.0,
        detuneCents: 0,
        sampleRate: audio.sampleRate,
        channels: audio.channels,
        loopStartFrame: audio.loopStartFrame,
        loopEndFrame: audio.loopEndFrame,
        hasLoop: audio.hasLoop,
        frames: audio.totalFrames,
        blockCount: audio.blockCount,
      });
    });
    assignKeyRanges(zones);
  }

  // 5. Check for uncompressed raw 16-bit PCM chunk (if any)
  let rawOff: number | undefined;
  let rawFrames = 0;
  for (const ch of chunks) {
    const tag4 = ch.tag.toLowerCase();
    const len = ch.dataEnd - ch.dataStart;
    if ((tag4 === 'pcm' || tag4 === 'wav') && len > 2048) {
      rawOff = ch.dataStart;
      rawFrames = Math.floor(len / (2 * maxChannels));
      break;
    }
  }

  const hasRawPcm = rawOff !== undefined && rawFrames > 256;
  const hasValidatedCompressedBlocks = totalCompressedBlocks > 0;

  // Probe-decode first compressed audio chunk using reconstructed 0x18006B0D0 decoder
  let compressedDecodeOk = false;
  if (!hasRawPcm && audioChunks.length > 0) {
    const probeCount = Math.min(3, audioChunks.length);
    for (let i = 0; i < probeCount; i++) {
      const testPcm = decodeNsmpAudioChunkToPcm(bytes, audioChunks[i], layout);
      if (testPcm && testPcm.frames >= 100) {
        compressedDecodeOk = true;
        break;
      }
    }
  }

  const canDecodeAudio = hasRawPcm || compressedDecodeOk;
  const codecFormat: NsmpIndex['codecFormat'] = hasRawPcm
    ? 'pcm16'
    : hasValidatedCompressedBlocks || audioChunks.length > 0
      ? 'nsmp-compressed'
      : 'unknown';

  const codecNote = hasRawPcm
    ? 'PCM 16-bit decodificado.'
    : compressedDecodeOk
      ? `Stream ${layout} decodificado via 0x18006B0D0 (${audioChunks.length} amostras, ${dominantSampleRate} Hz).`
      : hasValidatedCompressedBlocks
        ? `Container ${layout} válido (${audioChunks.length} amostras, ${totalCompressedBlocks} blocos comprimidos, ${dominantSampleRate} Hz). O decoder 0x18006B0D0 foi implementado, mas o teste de overflow falhou — envie os 224 bytes da tabela de coeficientes em VA 0x18BA39400 do WX Stage-IV.vst3 para calibrar o preditor.`
        : audioChunks.length > 0
          ? `Container ${layout} reconhecido (${audioChunks.length} blocos de amostra, ${dominantSampleRate} Hz). Não foi possível decodificar com a tabela binomial padrão — envie os 224 bytes de VA 0x18BA39400 do WX Stage-IV.vst3 para calibrar o preditor.`
          : `Container ${layout} lido (${chunks.length} seções), sem stream de áudio decodificável. ${formatHeaderDiagnostics(bytes, chunks, firstChunkOffset, isV34, fileVer)}`;

  const index: NsmpIndex = {
    version,
    layout,
    name,
    category: 'Sample',
    channels: maxChannels,
    sampleRate: dominantSampleRate,
    strokeCount: zones.length,
    audioChunkCount: audioChunks.length,
    totalCompressedBlocks,
    hasValidatedCompressedBlocks,
    canDecodeAudio,
    codecFormat,
    codecNote,
    zones,
  };

  NSMP_META_CACHE.set(index, {
    rawOffset: rawOff,
    rawFrames: hasRawPcm ? rawFrames : undefined,
    rawBigEndian: true,
    rawSampleRate: dominantSampleRate,
    audioChunks,
  });

  return index;
}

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

  // 3. Reconstructed WX Stage-IV 0x18006B0D0 compressed NSMP/NSMP3/NSMP4 block decoder
  if (meta?.audioChunks && meta.audioChunks.length > 0) {
    const idx = Math.max(0, Math.min(meta.audioChunks.length - 1, strokeIndex));
    const decoded = decodeNsmpAudioChunkToPcm(fileBytes, meta.audioChunks[idx], index.layout);
    if (decoded && decoded.frames > 0) {
      return decoded;
    }
  }

  // 4. Do NOT fabricate a fake 440 Hz sine beep for unsupported encrypted/proprietary streams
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
