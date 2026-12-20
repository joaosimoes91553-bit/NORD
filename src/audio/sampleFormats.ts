import {
  extractNs4pSampleReferences,
  parseNs4pBytesToProgram,
  readFileSlice,
} from '../utils/ns4Inspector';
import { OrganParams, PianoParams, StageProgram, SynthParams } from '../types/synth';
import {
  NORD_SAMPLE_RATE,
  NpnoRuntimeBank,
  createNpnoRuntimeBank,
  createStreamedNpnoRuntimeBank,
  getOrDecodeNpnoStrokeAsync,
  prewarmNpnoAnchorStrokes,
  prewarmNpnoAnchorStrokesAsync,
} from './nordNpnoDecoder';
import {
  NsmpRuntimeBank,
  createNsmpRuntimeBank,
  getOrDecodeNsmpStroke,
} from './nordNsmpDecoder';

const IS_MOBILE_FORMATS =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const NPNO_STREAM_THRESHOLD_BYTES = IS_MOBILE_FORMATS ? 48 * 1024 * 1024 : 512 * 1024 * 1024;
const MAX_SF_DECODED_CACHE = IS_MOBILE_FORMATS ? 48 : 180;
const MAX_SF_DECODED_BYTES = IS_MOBILE_FORMATS ? 64 * 1024 * 1024 : 220 * 1024 * 1024;

export type SampleFormatType =
  | 'sf2'
  | 'sf3'
  | 'sfz'
  | 'npno'
  | 'nsmp'
  | 'nsmp3'
  | 'nsmp4'
  | 'ns4p'
  | 'audio';

export interface SampleZoneSpec {
  id: string;
  loKey: number;
  hiKey: number;
  loVel: number;
  hiVel: number;
  rootKey: number;
  tuneCents: number;
  gain: number;
  pan: number;
  loopMode: 'none' | 'continuous' | 'sustain';
  loopStartSec?: number;
  loopEndSec?: number;
  loopStartFrames?: number;
  loopEndFrames?: number;
  attackSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseSec: number;
  loadBuffer: (ctx: BaseAudioContext) => Promise<AudioBuffer | null>;
}

export interface ParsedInstrumentPreset {
  id: string;
  name: string;
  presetName: string;
  bankLabel?: string;
  format: SampleFormatType;
  fileName: string;
  isPlayableSample: boolean;
  zones: SampleZoneSpec[];
  npnoBank?: NpnoRuntimeBank;
  nsmpBank?: NsmpRuntimeBank;
  ns4pProgram?: StageProgram;
  ns4pRefs?: string[];
  nordFallbackHint?: {
    category: 'piano' | 'organ' | 'synth';
    pianoModel?: PianoParams['model'];
    organModel?: OrganParams['model'];
    synthPreset?: Partial<SynthParams>;
  };
}

export async function parseNs4pFile(
  file: File,
  idPrefix: string
): Promise<ParsedInstrumentPreset> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const program = parseNs4pBytesToProgram(bytes, file.name, 0);
  const refs = extractNs4pSampleReferences(bytes, file.name);
  return {
    id: `${idPrefix}:ns4p:${program.name}`,
    name: program.name,
    presetName: `${program.name} (.ns4p)`,
    bankLabel: `Nord Stage 4 Program (${program.category})`,
    format: 'ns4p',
    fileName: file.name,
    isPlayableSample: true,
    zones: [],
    ns4pProgram: program,
    ns4pRefs: refs,
  };
}

export function createNsmpPresetFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  idPrefix: string,
  ctx?: BaseAudioContext | null
): ParsedInstrumentPreset {
  const bank = createNsmpRuntimeBank(buffer);
  const lower = fileName.toLowerCase();
  const format: SampleFormatType = lower.endsWith('.nsmp4')
    ? 'nsmp4'
    : lower.endsWith('.nsmp3')
      ? 'nsmp3'
      : 'nsmp';
  const cleanTitle = bank.index.name || fileName.replace(/\.(nsmp4|nsmp3|nsmp)$/i, '').trim();

  const zones: SampleZoneSpec[] = bank.index.zones.map((z, idx) => {
    const hasValidLoop =
      z.hasLoop && z.loopEndFrame > z.loopStartFrame && z.sampleRate > 0;
    return {
      id: `nsmp-${idx}`,
      loKey: z.lowKey,
      hiKey: z.highKey,
      loVel: z.velMin,
      hiVel: z.velMax,
      rootKey: z.rootKey,
      tuneCents: z.detuneCents,
      gain: z.gainLinear,
      pan: 0,
      loopMode: hasValidLoop ? 'continuous' : 'none',
      loopStartSec: hasValidLoop ? z.loopStartFrame / z.sampleRate : undefined,
      loopEndSec: hasValidLoop ? z.loopEndFrame / z.sampleRate : undefined,
      attackSec: 0.005,
      decaySec: 1.2,
      sustainLevel: 0.9,
      releaseSec: 0.3,
      loadBuffer: async (audioCtx: BaseAudioContext) => {
        const reg = getOrDecodeNsmpStroke(bank, z.strokeIndex, audioCtx);
        return reg.buffer;
      },
    };
  });

  const channelLabel = bank.index.channels === 2 ? 'Estéreo' : 'Mono';

  return {
    id: `${idPrefix}:${format}:${cleanTitle}`,
    name: cleanTitle,
    presetName: `${cleanTitle} (${bank.index.layout})`,
    bankLabel: `Nord Sample Library (${bank.index.layout} · ${channelLabel} · ${bank.index.sampleRate} Hz)`,
    format,
    fileName,
    isPlayableSample: bank.index.canDecodeAudio && zones.length > 0,
    zones,
    nsmpBank: bank,
  };
}

export async function parseNsmpFile(
  file: File,
  idPrefix: string,
  ctx?: BaseAudioContext | null
): Promise<ParsedInstrumentPreset> {
  const buffer = await file.arrayBuffer();
  return createNsmpPresetFromBuffer(buffer, file.name, idPrefix, ctx);
}

export async function parseNpnoFile(
  file: File,
  idPrefix: string,
  ctx?: BaseAudioContext | null
): Promise<ParsedInstrumentPreset> {
  if (file.size > NPNO_STREAM_THRESHOLD_BYTES) {
    const bank = await createStreamedNpnoRuntimeBank(file);
    await prewarmNpnoAnchorStrokesAsync(bank, ctx);
    return createNpnoPresetFromBank(bank, file.name, idPrefix);
  }
  const buffer = await file.arrayBuffer();
  return createNpnoPresetFromBuffer(buffer, file.name, idPrefix, ctx);
}

export function createNpnoPresetFromBank(
  bank: NpnoRuntimeBank,
  fileName: string,
  idPrefix: string
): ParsedInstrumentPreset {
  const format: SampleFormatType = 'npno';
  const cleanTitle =
    bank.index.longName ||
    (bank.index.variant ? `${bank.index.name} ${bank.index.variant}` : bank.index.name) ||
    fileName.replace(/\.npno$/i, '').trim();

  const roots = bank.index.coveredRoots;
  const rootRanges = new Map<number, { lo: number; hi: number }>();
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i];
    const prev = i > 0 ? roots[i - 1] : 0;
    const next = i + 1 < roots.length ? roots[i + 1] : 127;
    const lo = i === 0 ? 0 : Math.floor((prev + r) / 2) + 1;
    const hi = i + 1 === roots.length ? 127 : Math.floor((r + next) / 2);
    rootRanges.set(r, { lo, hi });
  }

  const zones: SampleZoneSpec[] = bank.index.strokes.map((s) => {
    const rng = rootRanges.get(s.rootMidi) ?? { lo: 0, hi: 127 };
    const hasLoop = s.loopLenFrames > 0;
    const decayTimeSec =
      hasLoop && s.decayDbPerSec > 0
        ? Math.max(1.5, Math.min(24, 40 / s.decayDbPerSec))
        : Math.max(1.5, s.frames / NORD_SAMPLE_RATE);

    return {
      id: `npno-${s.strokeIndex}`,
      loKey: rng.lo,
      hiKey: rng.hi,
      loVel: s.velMin,
      hiVel: s.velMax,
      rootKey: s.rootMidi,
      tuneCents: bank.index.fineTuneCents[s.rootMidi] ?? 0,
      gain: s.gainLinear,
      pan: 0,
      loopMode: hasLoop ? 'continuous' : 'none',
      loopStartSec: hasLoop ? s.loopStartFrame / NORD_SAMPLE_RATE : undefined,
      loopEndSec: hasLoop ? (s.loopStartFrame + s.loopLenFrames) / NORD_SAMPLE_RATE : undefined,
      attackSec: 0.002,
      decaySec: decayTimeSec,
      sustainLevel: hasLoop && s.decayDbPerSec > 0 ? 0.01 : 0.95,
      releaseSec: 0.28,
      loadBuffer: async (audioCtx: BaseAudioContext) => {
        const reg = await getOrDecodeNpnoStrokeAsync(bank, s.strokeIndex, audioCtx);
        return reg?.buffer ?? null;
      },
    };
  });

  const verTag = `v${bank.index.libraryVersion}`;
  return {
    id: `${idPrefix}:${format}:${cleanTitle}`,
    name: bank.index.name || cleanTitle,
    presetName: `${cleanTitle} (${verTag})`,
    bankLabel: bank.index.description || `Nord Piano ${verTag}`,
    format,
    fileName,
    isPlayableSample: bank.index.strokes.length > 0,
    zones,
    npnoBank: bank,
  };
}

export function createNpnoPresetFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  idPrefix: string,
  ctx?: BaseAudioContext | null
): ParsedInstrumentPreset {
  const bank = createNpnoRuntimeBank(buffer);
  prewarmNpnoAnchorStrokes(bank, ctx);
  return createNpnoPresetFromBank(bank, fileName, idPrefix);
}

export async function parseNordLibraryFile(
  file: File,
  idPrefix: string,
  ctx?: BaseAudioContext | null
): Promise<ParsedInstrumentPreset> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.nsmp') || lower.endsWith('.nsmp3') || lower.endsWith('.nsmp4')) {
    return parseNsmpFile(file, idPrefix, ctx);
  }
  if (lower.endsWith('.npno')) {
    return parseNpnoFile(file, idPrefix, ctx);
  }
  const cleanName = file.name.replace(/\.(nsmp4|nsmp3|nsmp|npno)$/i, '').trim();
  return {
    id: `${idPrefix}:nsmp:${cleanName}`,
    name: cleanName,
    presetName: cleanName,
    format: 'nsmp',
    fileName: file.name,
    isPlayableSample: false,
    zones: [],
  };
}
interface Sf2PresetHeader {
  name: string;
  preset: number;
  bank: number;
  bagNdx: number;
}

interface Sf2InstHeader {
  name: string;
  bagNdx: number;
}

interface Sf2SampleHeader {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalKey: number;
  correction: number;
  sampleLink: number;
  sampleType: number;
}

interface Sf2GenMap {
  startAddrsOffset: number;
  endAddrsOffset: number;
  startloopAddrsOffset: number;
  endloopAddrsOffset: number;
  pan: number;
  attackVolEnv?: number;
  decayVolEnv?: number;
  sustainVolEnv?: number;
  releaseVolEnv?: number;
  instrument?: number;
  loKey: number;
  hiKey: number;
  loVel: number;
  hiVel: number;
  initialAttenuation: number;
  coarseTune: number;
  fineTune: number;
  sampleID?: number;
  sampleModes?: number;
  overridingRootKey?: number;
  hasPan: boolean;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function defaultGenMap(): Sf2GenMap {
  return {
    startAddrsOffset: 0,
    endAddrsOffset: 0,
    startloopAddrsOffset: 0,
    endloopAddrsOffset: 0,
    pan: 0,
    loKey: 0,
    hiKey: 127,
    loVel: 0,
    hiVel: 127,
    initialAttenuation: 0,
    coarseTune: 0,
    fineTune: 0,
    hasPan: false,
  };
}

function applySf2Generators(
  target: Sf2GenMap,
  pgenView: DataView,
  genStart: number,
  genEnd: number
): void {
  const maxGen = Math.floor(pgenView.byteLength / 4);
  const safeEnd = Math.min(genEnd, maxGen);
  for (let g = Math.max(0, genStart); g < safeEnd; g++) {
    const off = g * 4;
    const oper = pgenView.getUint16(off, true);
    const amountI16 = pgenView.getInt16(off + 2, true);
    const amountU16 = pgenView.getUint16(off + 2, true);
    const lo = pgenView.getUint8(off + 2);
    const hi = pgenView.getUint8(off + 3);

    switch (oper) {
      case 0:
        target.startAddrsOffset += amountI16;
        break;
      case 1:
        target.endAddrsOffset += amountI16;
        break;
      case 2:
        target.startloopAddrsOffset += amountI16;
        break;
      case 3:
        target.endloopAddrsOffset += amountI16;
        break;
      case 4:
        target.startAddrsOffset += amountI16 * 32768;
        break;
      case 12:
        target.endAddrsOffset += amountI16 * 32768;
        break;
      case 17:
        target.pan += amountI16;
        target.hasPan = true;
        break;
      case 34:
        target.attackVolEnv = (target.attackVolEnv ?? 0) + amountI16;
        break;
      case 36:
        target.decayVolEnv = (target.decayVolEnv ?? 0) + amountI16;
        break;
      case 37:
        target.sustainVolEnv = (target.sustainVolEnv ?? 0) + amountI16;
        break;
      case 38:
        target.releaseVolEnv = (target.releaseVolEnv ?? 0) + amountI16;
        break;
      case 41:
        target.instrument = amountU16;
        break;
      case 43:
        target.loKey = Math.max(target.loKey, Math.min(lo, hi));
        target.hiKey = Math.min(target.hiKey, Math.max(lo, hi));
        break;
      case 44:
        target.loVel = Math.max(target.loVel, Math.min(lo, hi));
        target.hiVel = Math.min(target.hiVel, Math.max(lo, hi));
        break;
      case 45:
        target.startloopAddrsOffset += amountI16 * 32768;
        break;
      case 48:
        target.initialAttenuation += amountI16;
        break;
      case 50:
        target.endloopAddrsOffset += amountI16 * 32768;
        break;
      case 51:
        target.coarseTune += amountI16;
        break;
      case 52:
        target.fineTune += amountI16;
        break;
      case 53:
        target.sampleID = amountU16;
        break;
      case 54:
        target.sampleModes = amountU16;
        break;
      case 58:
        if (amountI16 >= 0 && amountI16 <= 127) {
          target.overridingRootKey = amountI16;
        }
        break;
      default:
        break;
    }
  }
}

function sf2TimecentsToSec(tc: number | undefined, fallbackSec: number): number {
  if (tc === undefined) return fallbackSec;
  if (tc <= -11900) return fallbackSec;
  return Math.max(0.002, Math.min(20, Math.pow(2, tc / 1200)));
}

export async function parseSoundFontFile(
  file: File,
  idPrefix: string
): Promise<ParsedInstrumentPreset[]> {
  if (file.size < 32) {
    throw new Error(`${file.name}: arquivo SoundFont inválido ou vazio.`);
  }

  const headerBytes = await readFileSlice(file, 0, 12);
  const riffId = readAscii(headerBytes, 0, 4);
  const formId = readAscii(headerBytes, 8, 4);
  if (riffId !== 'RIFF' || formId !== 'sfbk') {
    throw new Error(
      `${file.name}: cabeçalho inválido (esperado RIFF/sfbk, encontrado "${riffId}/${formId}").`
    );
  }

  const headerView = new DataView(
    headerBytes.buffer,
    headerBytes.byteOffset,
    headerBytes.byteLength
  );
  const riffSize = headerView.getUint32(4, true);
  const riffEnd = Math.min(file.size, 8 + riffSize);

  let smplOffset = -1;
  let smplSize = 0;
  let sm24Offset = -1;
  let sm24Size = 0;
  let pdtaBytes: Uint8Array | null = null;

  let pos = 12;
  while (pos + 8 <= riffEnd) {
    const chBytes = await readFileSlice(file, pos, Math.min(riffEnd, pos + 12));
    if (chBytes.byteLength < 8) break;
    const chView = new DataView(chBytes.buffer, chBytes.byteOffset, chBytes.byteLength);
    const chId = readAscii(chBytes, 0, 4);
    const chSize = chView.getUint32(4, true);
    const payloadStart = pos + 8;
    const payloadEnd = Math.min(riffEnd, payloadStart + chSize);

    if (chId === 'LIST' && chBytes.byteLength >= 12) {
      const listType = readAscii(chBytes, 8, 4);
      if (listType === 'sdta') {
        let subPos = pos + 12;
        while (subPos + 8 <= payloadEnd) {
          const subHdr = await readFileSlice(file, subPos, subPos + 8);
          if (subHdr.byteLength < 8) break;
          const subView = new DataView(subHdr.buffer, subHdr.byteOffset, subHdr.byteLength);
          const subId = readAscii(subHdr, 0, 4);
          const subSize = subView.getUint32(4, true);
          if (subId === 'smpl') {
            smplOffset = subPos + 8;
            smplSize = Math.min(subSize, Math.max(0, payloadEnd - smplOffset));
          } else if (subId === 'sm24') {
            sm24Offset = subPos + 8;
            sm24Size = Math.min(subSize, Math.max(0, payloadEnd - sm24Offset));
          }
          subPos += 8 + subSize + (subSize & 1);
        }
      } else if (listType === 'pdta') {
        pdtaBytes = await readFileSlice(file, pos + 12, payloadEnd);
      }
    }

    const step = 8 + chSize + (chSize & 1);
    if (step <= 8) break;
    pos += step;
  }

  if (smplOffset < 0 || smplSize <= 0) {
    throw new Error(`${file.name}: bloco de áudio "sdta/smpl" não encontrado.`);
  }
  if (!pdtaBytes || pdtaBytes.byteLength < 32) {
    throw new Error(`${file.name}: tabela de presets "pdta" não encontrada.`);
  }

  const pdtaChunks = new Map<string, Uint8Array>();
  const pdtaView = new DataView(
    pdtaBytes.buffer,
    pdtaBytes.byteOffset,
    pdtaBytes.byteLength
  );
  let pPos = 0;
  while (pPos + 8 <= pdtaBytes.byteLength) {
    const id = readAscii(pdtaBytes, pPos, 4);
    const sz = pdtaView.getUint32(pPos + 4, true);
    const start = pPos + 8;
    const end = Math.min(pdtaBytes.byteLength, start + sz);
    pdtaChunks.set(id, pdtaBytes.subarray(start, end));
    const step = 8 + sz + (sz & 1);
    if (step <= 8) break;
    pPos += step;
  }

  const phdrBuf = pdtaChunks.get('phdr');
  const pbagBuf = pdtaChunks.get('pbag');
  const pgenBuf = pdtaChunks.get('pgen');
  const instBuf = pdtaChunks.get('inst');
  const ibagBuf = pdtaChunks.get('ibag');
  const igenBuf = pdtaChunks.get('igen');
  const shdrBuf = pdtaChunks.get('shdr');

  if (!phdrBuf || !pbagBuf || !pgenBuf || !instBuf || !ibagBuf || !igenBuf || !shdrBuf) {
    throw new Error(`${file.name}: estrutura pdta incompleta no SoundFont.`);
  }

  const makeView = (u8: Uint8Array) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

  const phdrView = makeView(phdrBuf);
  const phdrCount = Math.floor(phdrBuf.byteLength / 38);
  const phdrs: Sf2PresetHeader[] = [];
  for (let i = 0; i < phdrCount; i++) {
    const off = i * 38;
    phdrs.push({
      name: readAscii(phdrBuf, off, 20),
      preset: phdrView.getUint16(off + 20, true),
      bank: phdrView.getUint16(off + 22, true),
      bagNdx: phdrView.getUint16(off + 24, true),
    });
  }

  const pbagView = makeView(pbagBuf);
  const pbagCount = Math.floor(pbagBuf.byteLength / 4);
  const pbagGenNdx = new Uint16Array(pbagCount);
  for (let i = 0; i < pbagCount; i++) {
    pbagGenNdx[i] = pbagView.getUint16(i * 4, true);
  }
  const pgenView = makeView(pgenBuf);

  const instView = makeView(instBuf);
  const instCount = Math.floor(instBuf.byteLength / 22);
  const insts: Sf2InstHeader[] = [];
  for (let i = 0; i < instCount; i++) {
    const off = i * 22;
    insts.push({
      name: readAscii(instBuf, off, 20),
      bagNdx: instView.getUint16(off + 20, true),
    });
  }

  const ibagView = makeView(ibagBuf);
  const ibagCount = Math.floor(ibagBuf.byteLength / 4);
  const ibagGenNdx = new Uint16Array(ibagCount);
  for (let i = 0; i < ibagCount; i++) {
    ibagGenNdx[i] = ibagView.getUint16(i * 4, true);
  }
  const igenView = makeView(igenBuf);

  const shdrView = makeView(shdrBuf);
  const shdrCount = Math.floor(shdrBuf.byteLength / 46);
  const shdrs: Sf2SampleHeader[] = [];
  for (let i = 0; i < shdrCount; i++) {
    const off = i * 46;
    shdrs.push({
      name: readAscii(shdrBuf, off, 20),
      start: shdrView.getUint32(off + 20, true),
      end: shdrView.getUint32(off + 24, true),
      startLoop: shdrView.getUint32(off + 28, true),
      endLoop: shdrView.getUint32(off + 32, true),
      sampleRate: shdrView.getUint32(off + 36, true),
      originalKey: shdrView.getUint8(off + 40),
      correction: shdrView.getInt8(off + 41),
      sampleLink: shdrView.getUint16(off + 42, true),
      sampleType: shdrView.getUint16(off + 44, true),
    });
  }

  // Preload smpl payload into RAM only when small; larger SoundFonts (no size limit) stream via File.slice
  let ramSmpl: Uint8Array | null = null;
  let ramSm24: Uint8Array | null = null;
  const ramSmplLimit = IS_MOBILE_FORMATS ? 24 * 1024 * 1024 : 64 * 1024 * 1024;
  if (file.size <= ramSmplLimit) {
    ramSmpl = await readFileSlice(file, smplOffset, smplOffset + smplSize);
    if (sm24Offset > 0 && sm24Size > 0) {
      ramSm24 = await readFileSlice(file, sm24Offset, sm24Offset + sm24Size);
    }
  }

  const isSf3Ext = file.name.toLowerCase().endsWith('.sf3');
  const format: SampleFormatType = isSf3Ext ? 'sf3' : 'sf2';
  const cleanFileName = file.name.replace(/\.(sf2|sf3)$/i, '').trim();

  // LRU-bounded (count + byte budget) decoded sample cache across presets in this SoundFont file
  const decodedCache = new Map<string, { promise: Promise<AudioBuffer | null>; bytes: number }>();
  let decodedCacheBytes = 0;
  const evictSfCache = () => {
    while (
      (decodedCache.size > MAX_SF_DECODED_CACHE || decodedCacheBytes > MAX_SF_DECODED_BYTES) &&
      decodedCache.size > 8
    ) {
      const oldestKey = decodedCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldEntry = decodedCache.get(oldestKey);
      decodedCache.delete(oldestKey);
      if (oldEntry) decodedCacheBytes = Math.max(0, decodedCacheBytes - oldEntry.bytes);
    }
  };

  const loadSfSampleBuffer = (
    ctx: BaseAudioContext,
    sh: Sf2SampleHeader,
    sampleId: number,
    startOffsetSamples: number,
    endOffsetSamples: number
  ): Promise<AudioBuffer | null> => {
    const isCompressedSf3 = (sh.sampleType & 0x10) !== 0 || isSf3Ext;
    const sStart = Math.max(0, sh.start + (isCompressedSf3 ? 0 : startOffsetSamples));
    const sEnd = Math.max(sStart, sh.end + (isCompressedSf3 ? 0 : endOffsetSamples));
    const cacheKey = `${sampleId}:${sStart}:${sEnd}`;
    const existing = decodedCache.get(cacheKey);
    if (existing) {
      decodedCache.delete(cacheKey);
      decodedCache.set(cacheKey, existing);
      return existing.promise;
    }

    const task = (async (): Promise<AudioBuffer | null> => {
      try {
        if (sEnd <= sStart) return null;

        if (isCompressedSf3) {
          const byteStart = sStart;
          const byteEnd = Math.min(smplSize, sEnd);
          if (byteEnd <= byteStart) return null;
          const rawSlice = ramSmpl
            ? ramSmpl.subarray(byteStart, byteEnd)
            : await readFileSlice(file, smplOffset + byteStart, smplOffset + byteEnd);
          const isOgg =
            rawSlice.byteLength >= 4 &&
            rawSlice[0] === 0x4f &&
            rawSlice[1] === 0x67 &&
            rawSlice[2] === 0x67 &&
            rawSlice[3] === 0x53;
          if (isOgg || isSf3Ext) {
            const copy = new Uint8Array(rawSlice.byteLength);
            copy.set(rawSlice);
            try {
              return await ctx.decodeAudioData(copy.buffer);
            } catch {
              if ((sh.sampleType & 0x10) !== 0) return null;
            }
          }
        }

        // Standard 16-bit (or 24-bit with sm24) PCM SoundFont sample
        const maxSamples = Math.floor(smplSize / 2);
        const clampedStart = Math.min(maxSamples, sStart);
        const clampedEnd = Math.min(maxSamples, sEnd);
        const frameCount = clampedEnd - clampedStart;
        if (frameCount <= 0) return null;

        const byteStart = clampedStart * 2;
        const byteEnd = clampedEnd * 2;
        const pcmBytes = ramSmpl
          ? ramSmpl.subarray(byteStart, byteEnd)
          : await readFileSlice(file, smplOffset + byteStart, smplOffset + byteEnd);

        const pcmView = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
        const actualFrames = Math.min(frameCount, Math.floor(pcmBytes.byteLength / 2));
        if (actualFrames <= 0) return null;

        const hasSm24 = sm24Offset > 0 && sm24Size >= clampedEnd;
        let sm24Bytes: Uint8Array | null = null;
        if (hasSm24) {
          sm24Bytes = ramSm24
            ? ramSm24.subarray(clampedStart, clampedEnd)
            : await readFileSlice(file, sm24Offset + clampedStart, sm24Offset + clampedEnd);
        }

        const rawRate = sh.sampleRate > 0 ? sh.sampleRate : 44100;
        const targetRate = rawRate >= 8000 && rawRate <= 192000 ? rawRate : 44100;
        const buf = ctx.createBuffer(1, actualFrames, targetRate);
        const ch = buf.getChannelData(0);

        if (sm24Bytes && sm24Bytes.byteLength >= actualFrames) {
          for (let i = 0; i < actualFrames; i++) {
            const hi16 = pcmView.getInt16(i * 2, true);
            const lo8 = sm24Bytes[i];
            const val24 = (hi16 << 8) | lo8;
            ch[i] = val24 / 8388608;
          }
        } else if ((pcmBytes.byteOffset & 1) === 0) {
          const i16 = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, actualFrames);
          const inv = 1 / 32768;
          for (let i = 0; i < actualFrames; i++) {
            ch[i] = i16[i] * inv;
          }
        } else {
          const inv = 1 / 32768;
          for (let i = 0; i < actualFrames; i++) {
            ch[i] = pcmView.getInt16(i * 2, true) * inv;
          }
        }
        return buf;
      } catch {
        return null;
      }
    })();

    const entry = { promise: task, bytes: 0 };
    decodedCache.set(cacheKey, entry);
    void task.then((buf) => {
      if (!buf || decodedCache.get(cacheKey) !== entry) return;
      const bufBytes = Math.max(4096, buf.length * buf.numberOfChannels * 4);
      entry.bytes = bufBytes;
      decodedCacheBytes += bufBytes;
      evictSfCache();
    });
    evictSfCache();
    return task;
  };

  // Pre-extract instrument zones so shared instruments don't need repeated decoding
  type RawInstZone = {
    gens: Sf2GenMap;
  };
  const getInstZones = (instIdx: number): RawInstZone[] => {
    if (instIdx < 0 || instIdx + 1 >= insts.length) return [];
    const bagStart = insts[instIdx].bagNdx;
    const bagEnd = Math.min(ibagCount - 1, insts[instIdx + 1].bagNdx);
    if (bagEnd <= bagStart) return [];

    let globalGens = defaultGenMap();
    const out: RawInstZone[] = [];

    for (let b = bagStart; b < bagEnd; b++) {
      const gStart = ibagGenNdx[b];
      const gEnd = ibagGenNdx[b + 1];
      const local = defaultGenMap();
      applySf2Generators(local, igenView, gStart, gEnd);

      // First bag without sampleID is the instrument's global zone
      if (b === bagStart && local.sampleID === undefined) {
        globalGens = local;
        continue;
      }
      if (local.sampleID === undefined) continue;

      const merged: Sf2GenMap = {
        startAddrsOffset: globalGens.startAddrsOffset + local.startAddrsOffset,
        endAddrsOffset: globalGens.endAddrsOffset + local.endAddrsOffset,
        startloopAddrsOffset: globalGens.startloopAddrsOffset + local.startloopAddrsOffset,
        endloopAddrsOffset: globalGens.endloopAddrsOffset + local.endloopAddrsOffset,
        pan: local.hasPan ? local.pan : globalGens.pan,
        hasPan: local.hasPan || globalGens.hasPan,
        attackVolEnv: local.attackVolEnv ?? globalGens.attackVolEnv,
        decayVolEnv: local.decayVolEnv ?? globalGens.decayVolEnv,
        sustainVolEnv: local.sustainVolEnv ?? globalGens.sustainVolEnv,
        releaseVolEnv: local.releaseVolEnv ?? globalGens.releaseVolEnv,
        loKey: local.loKey !== 0 || local.hiKey !== 127 ? local.loKey : globalGens.loKey,
        hiKey: local.loKey !== 0 || local.hiKey !== 127 ? local.hiKey : globalGens.hiKey,
        loVel: local.loVel !== 0 || local.hiVel !== 127 ? local.loVel : globalGens.loVel,
        hiVel: local.loVel !== 0 || local.hiVel !== 127 ? local.hiVel : globalGens.hiVel,
        initialAttenuation: local.initialAttenuation + globalGens.initialAttenuation,
        coarseTune: local.coarseTune + globalGens.coarseTune,
        fineTune: local.fineTune + globalGens.fineTune,
        sampleID: local.sampleID,
        sampleModes: local.sampleModes ?? globalGens.sampleModes,
        overridingRootKey: local.overridingRootKey ?? globalGens.overridingRootKey,
      };
      out.push({ gens: merged });
    }
    return out;
  };

  const presets: ParsedInstrumentPreset[] = [];
  const totalPresets = Math.max(0, phdrs.length - 1);

  for (let p = 0; p < totalPresets; p++) {
    const hdr = phdrs[p];
    if (hdr.name === 'EOP') continue;
    const pBagStart = hdr.bagNdx;
    const pBagEnd = Math.min(pbagCount - 1, phdrs[p + 1].bagNdx);
    if (pBagEnd <= pBagStart) continue;

    let pGlobal = defaultGenMap();
    const zones: SampleZoneSpec[] = [];

    for (let pb = pBagStart; pb < pBagEnd; pb++) {
      const gStart = pbagGenNdx[pb];
      const gEnd = pbagGenNdx[pb + 1];
      const pLocal = defaultGenMap();
      applySf2Generators(pLocal, pgenView, gStart, gEnd);

      if (pb === pBagStart && pLocal.instrument === undefined) {
        pGlobal = pLocal;
        continue;
      }
      if (pLocal.instrument === undefined) continue;

      const pKeyLo = Math.max(pGlobal.loKey, pLocal.loKey);
      const pKeyHi = Math.min(pGlobal.hiKey, pLocal.hiKey);
      const pVelLo = Math.max(pGlobal.loVel, pLocal.loVel);
      const pVelHi = Math.min(pGlobal.hiVel, pLocal.hiVel);
      if (pKeyLo > pKeyHi || pVelLo > pVelHi) continue;

      const instZones = getInstZones(pLocal.instrument);
      for (let zi = 0; zi < instZones.length; zi++) {
        const iz = instZones[zi].gens;
        if (iz.sampleID === undefined || iz.sampleID >= shdrs.length) continue;
        const sh = shdrs[iz.sampleID];
        // Skip ROM samples and empty samples
        if ((sh.sampleType & 0x8000) !== 0) continue;
        if (sh.name === 'EOS') continue;

        const loKey = Math.max(pKeyLo, iz.loKey);
        const hiKey = Math.min(pKeyHi, iz.hiKey);
        const loVel = Math.max(pVelLo, iz.loVel);
        const hiVel = Math.min(pVelHi, iz.hiVel);
        if (loKey > hiKey || loVel > hiVel) continue;

        const isCompressed = (sh.sampleType & 0x10) !== 0 || isSf3Ext;
        const sStart = sh.start + (isCompressed ? 0 : iz.startAddrsOffset);
        const sEnd = sh.end + (isCompressed ? 0 : iz.endAddrsOffset);
        if (sEnd <= sStart) continue;

        const rawRate = sh.sampleRate > 0 ? sh.sampleRate : 44100;
        const effectiveBufRate = rawRate >= 8000 && rawRate <= 192000 ? rawRate : 44100;
        const ratePitchAdjustCents =
          rawRate !== effectiveBufRate ? Math.log2(rawRate / effectiveBufRate) * 1200 : 0;

        const rootKey =
          iz.overridingRootKey !== undefined
            ? iz.overridingRootKey
            : sh.originalKey <= 127
              ? sh.originalKey
              : 60;

        const safeCorrection = Math.max(-99, Math.min(99, sh.correction));
        const totalCoarse = pGlobal.coarseTune + pLocal.coarseTune + iz.coarseTune;
        const totalFine = pGlobal.fineTune + pLocal.fineTune + iz.fineTune + safeCorrection;
        const tuneCents = totalCoarse * 100 + totalFine + ratePitchAdjustCents;

        const totalAttenCb = Math.max(
          0,
          pGlobal.initialAttenuation + pLocal.initialAttenuation + iz.initialAttenuation
        );
        const gain = Math.max(0.06, Math.min(1, Math.pow(10, -totalAttenCb / 200)));

        const panRaw = iz.pan + pLocal.pan + pGlobal.pan;
        let pan = Math.max(-1, Math.min(1, panRaw / 500));
        if (!iz.hasPan && !pLocal.hasPan && !pGlobal.hasPan) {
          if ((sh.sampleType & 2) !== 0) pan = 0.85;
          else if ((sh.sampleType & 4) !== 0) pan = -0.85;
        }

        const modeBits = (iz.sampleModes ?? 0) & 0x03;
        const loopMode: SampleZoneSpec['loopMode'] =
          modeBits === 1 ? 'continuous' : modeBits === 3 ? 'sustain' : 'none';

        let loopStartSec: number | undefined;
        let loopEndSec: number | undefined;
        if (loopMode !== 'none') {
          if (isCompressed) {
            if (sh.endLoop > sh.startLoop) {
              loopStartSec = sh.startLoop / effectiveBufRate;
              loopEndSec = sh.endLoop / effectiveBufRate;
            }
          } else {
            const ls = sh.startLoop + iz.startloopAddrsOffset - sStart;
            const le = sh.endLoop + iz.endloopAddrsOffset - sStart;
            const totalFrames = sEnd - sStart;
            if (ls >= 0 && le > ls && le <= totalFrames + 64) {
              loopStartSec = ls / effectiveBufRate;
              loopEndSec = Math.min((totalFrames - 1) / effectiveBufRate, le / effectiveBufRate);
            }
          }
        }

        const attTc =
          (iz.attackVolEnv ?? -12000) +
          (pLocal.attackVolEnv ?? 0) +
          (pGlobal.attackVolEnv ?? 0);
        const decTc =
          (iz.decayVolEnv ?? -12000) +
          (pLocal.decayVolEnv ?? 0) +
          (pGlobal.decayVolEnv ?? 0);
        const relTc =
          (iz.releaseVolEnv ?? -9000) +
          (pLocal.releaseVolEnv ?? 0) +
          (pGlobal.releaseVolEnv ?? 0);
        const sustCb = Math.max(
          0,
          (iz.sustainVolEnv ?? 0) +
            (pLocal.sustainVolEnv ?? 0) +
            (pGlobal.sustainVolEnv ?? 0)
        );

        const attackSec = sf2TimecentsToSec(attTc, 0.004);
        const decaySec = sf2TimecentsToSec(decTc, 1.4);
        const releaseSec = sf2TimecentsToSec(relTc, 0.25);
        const sustainLevel = Math.max(0.01, Math.min(1, Math.pow(10, -sustCb / 200)));

        const sampleIdRef = iz.sampleID;
        const startOff = iz.startAddrsOffset;
        const endOff = iz.endAddrsOffset;

        zones.push({
          id: `sf-${hdr.bank}-${hdr.preset}-${zones.length}`,
          loKey,
          hiKey,
          loVel,
          hiVel,
          rootKey,
          tuneCents,
          gain,
          pan,
          loopMode,
          loopStartSec,
          loopEndSec,
          attackSec,
          decaySec,
          sustainLevel,
          releaseSec,
          loadBuffer: (ctx: BaseAudioContext) =>
            loadSfSampleBuffer(ctx, sh, sampleIdRef, startOff, endOff),
        });
      }
    }

    if (zones.length === 0) continue;

    const bankTag = `${String(hdr.bank).padStart(3, '0')}:${String(hdr.preset).padStart(3, '0')}`;
    const displayName = hdr.name || cleanFileName;
    presets.push({
      id: `${idPrefix}:${format}:${hdr.bank}:${hdr.preset}:${displayName}`,
      name: displayName,
      presetName: `${bankTag} · ${displayName}`,
      bankLabel: cleanFileName,
      format,
      fileName: file.name,
      isPlayableSample: true,
      zones,
    });
  }

  presets.sort((a, b) => a.presetName.localeCompare(b.presetName));
  return presets;
}

const NOTE_NAME_SEMITONES: Record<string, number> = {
  c: 0,
  'c#': 1,
  db: 1,
  d: 2,
  'd#': 3,
  eb: 3,
  e: 4,
  f: 5,
  'f#': 6,
  gb: 6,
  g: 7,
  'g#': 8,
  ab: 8,
  a: 9,
  'a#': 10,
  bb: 10,
  b: 11,
};

function parseSfzNote(val: string, fallback: number): number {
  const trimmed = val.trim().toLowerCase();
  if (/^-?\d+$/.test(trimmed)) {
    return Math.max(0, Math.min(127, Number(trimmed)));
  }
  const m = /^([a-g][#b]?)(-?\d)$/.exec(trimmed);
  if (!m) return fallback;
  const semi = NOTE_NAME_SEMITONES[m[1]];
  if (semi === undefined) return fallback;
  const oct = Number(m[2]);
  return Math.max(0, Math.min(127, (oct + 1) * 12 + semi));
}

function stripSfzComments(input: string): string {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    if (input[i] === '/' && i + 1 < n && input[i + 1] === '/') {
      while (i < n && input[i] !== '\n') i++;
    } else if (input[i] === '/' && i + 1 < n && input[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i = Math.min(i + 2, n);
      out += ' ';
    } else {
      out += input[i++];
    }
  }
  return out;
}

function looksLikeSfzOpcodeStart(text: string, pos: number): boolean {
  let q = pos;
  const n = text.length;
  while (q < n && /[a-zA-Z0-9_$]/.test(text[q])) q++;
  return q > pos && q < n && text[q] === '=';
}

function parseFiniteNum(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

async function preprocessSfzText(
  file: File,
  folderFileMap: Map<string, File>,
  sfzDir: string,
  defines: Map<string, string>,
  depth: number
): Promise<string> {
  let raw = await file.text();
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const cleaned = stripSfzComments(raw);
  const lines = cleaned.split(/\r?\n/);
  const parts: string[] = [];

  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('#define')) {
      const rest = t.slice(7).trim();
      const sp = rest.search(/[ \t]/);
      const name = sp < 0 ? rest : rest.slice(0, sp);
      const value = sp < 0 ? '' : rest.slice(sp).trim();
      if (name) defines.set(name, value);
      continue;
    }
    if (t.startsWith('#include')) {
      const q1 = t.indexOf('"');
      const q2 = t.lastIndexOf('"');
      if (q1 >= 0 && q2 > q1 && depth < 8) {
        const inc = t.slice(q1 + 1, q2).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        const incBase = inc.split('/').pop() ?? inc;
        const incFile =
          folderFileMap.get(`${sfzDir}${inc}`) ??
          folderFileMap.get(inc) ??
          folderFileMap.get(incBase);
        if (incFile) {
          parts.push(await preprocessSfzText(incFile, folderFileMap, sfzDir, defines, depth + 1));
        }
      }
      continue;
    }
    let processed = line;
    if (defines.size > 0 && processed.includes('$')) {
      const names = Array.from(defines.keys()).sort((a, b) => b.length - a.length);
      for (const name of names) {
        const val = defines.get(name) ?? '';
        processed = processed.split(name).join(val);
      }
    }
    parts.push(processed);
  }
  return parts.join('\n');
}

export async function parseSfzFile(
  sfzFile: File,
  folderFileMap: Map<string, File>,
  idPrefix: string
): Promise<ParsedInstrumentPreset | null> {
  const cleanName = sfzFile.name.replace(/\.sfz$/i, '').trim();
  const sfzRel = ((sfzFile as File & { webkitRelativePath?: string }).webkitRelativePath || sfzFile.name).replace(/\\/g, '/');
  const sfzDir = sfzRel.includes('/') ? sfzRel.slice(0, sfzRel.lastIndexOf('/') + 1).toLowerCase() : '';

  const text = await preprocessSfzText(sfzFile, folderFileMap, sfzDir, new Map(), 0);

  let defaultPath = '';
  const globalOps: Record<string, string> = {};
  const masterOps: Record<string, string> = {};
  const groupOps: Record<string, string> = {};
  const regionList: Array<Record<string, string>> = [];
  type SfzSection = 'none' | 'control' | 'global' | 'master' | 'group' | 'region';
  let currentSection: SfzSection = 'none';
  let currentRegion: Record<string, string> | null = null;

  let i = 0;
  const n = text.length;
  while (i < n) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    if (text[i] === '<') {
      const j = text.indexOf('>', i);
      if (j < 0) break;
      const h = text.slice(i + 1, j).trim().toLowerCase();
      if (h === 'control') {
        currentSection = 'control';
      } else if (h === 'global') {
        currentSection = 'global';
        Object.keys(globalOps).forEach((k) => delete globalOps[k]);
        Object.keys(masterOps).forEach((k) => delete masterOps[k]);
        Object.keys(groupOps).forEach((k) => delete groupOps[k]);
      } else if (h === 'master') {
        currentSection = 'master';
        Object.keys(masterOps).forEach((k) => delete masterOps[k]);
        Object.keys(groupOps).forEach((k) => delete groupOps[k]);
      } else if (h === 'group') {
        currentSection = 'group';
        Object.keys(groupOps).forEach((k) => delete groupOps[k]);
      } else if (h === 'region') {
        currentSection = 'region';
        currentRegion = { ...globalOps, ...masterOps, ...groupOps };
        regionList.push(currentRegion);
      } else {
        currentSection = 'none';
      }
      i = j + 1;
      continue;
    }

    const eq = text.indexOf('=', i);
    if (eq < 0) break;
    const rawName = text.slice(i, eq);
    if (/[\s<]/.test(rawName)) {
      while (i < n && !/\s/.test(text[i])) i++;
      continue;
    }
    const key = rawName.toLowerCase();
    const vStart = eq + 1;
    let k = vStart;
    while (k < n) {
      if (/\s/.test(text[k])) {
        let p = k;
        while (p < n && /\s/.test(text[p])) p++;
        if (p >= n || text[p] === '<' || looksLikeSfzOpcodeStart(text, p)) break;
        k = p;
      } else {
        k++;
      }
    }
    const val = text.slice(vStart, k).trim();
    if (currentSection === 'control' && key === 'default_path') {
      defaultPath = val.replace(/\\/g, '/');
    } else if (currentSection === 'global') {
      globalOps[key] = val;
    } else if (currentSection === 'master') {
      masterOps[key] = val;
    } else if (currentSection === 'group') {
      groupOps[key] = val;
    } else if (currentSection === 'region' && currentRegion) {
      currentRegion[key] = val;
    }
    i = k;
  }

  const bufferCache = new Map<File, { promise: Promise<AudioBuffer | null>; bytes: number }>();
  let bufferCacheBytes = 0;
  const evictSfzCache = () => {
    while (
      (bufferCache.size > MAX_SF_DECODED_CACHE || bufferCacheBytes > MAX_SF_DECODED_BYTES) &&
      bufferCache.size > 6
    ) {
      const oldestFile = bufferCache.keys().next().value;
      if (oldestFile === undefined) break;
      const oldEntry = bufferCache.get(oldestFile);
      bufferCache.delete(oldestFile);
      if (oldEntry) bufferCacheBytes = Math.max(0, bufferCacheBytes - oldEntry.bytes);
    }
  };
  const zones: SampleZoneSpec[] = [];

  for (let idx = 0; idx < regionList.length; idx++) {
    const r = regionList[idx];
    if (!r.sample || r.sample.startsWith('*')) continue;
    // Skip key-off release noise triggers during attack playback (matches Bank::findZones)
    if ((r.trigger ?? '').toLowerCase() === 'release') continue;

    const normSample = `${defaultPath}${r.sample}`.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const baseName = normSample.split('/').pop() ?? normSample;
    const sampleFile =
      folderFileMap.get(`${sfzDir}${normSample}`) ??
      folderFileMap.get(normSample) ??
      folderFileMap.get(baseName);
    if (!sampleFile) continue;

    const keyVal = r.key ? parseSfzNote(r.key, 60) : undefined;
    let loKey = r.lokey ? parseSfzNote(r.lokey, 0) : keyVal ?? 0;
    let hiKey = r.hikey ? parseSfzNote(r.hikey, 127) : keyVal ?? 127;
    if (loKey > hiKey) [loKey, hiKey] = [hiKey, loKey];
    const rootKey = r.pitch_keycenter ? parseSfzNote(r.pitch_keycenter, 60) : keyVal ?? loKey;
    let loVel = r.lovel ? Math.max(0, Math.min(127, Math.round(parseFiniteNum(r.lovel, 0)))) : 0;
    let hiVel = r.hivel ? Math.max(0, Math.min(127, Math.round(parseFiniteNum(r.hivel, 127)))) : 127;
    if (loVel > hiVel) [loVel, hiVel] = [hiVel, loVel];
    const tuneCents = parseFiniteNum(r.tune, 0) + parseFiniteNum(r.transpose, 0) * 100;
    const volDb = parseFiniteNum(r.volume, 0);
    const gain = Math.max(0.05, Math.min(1.5, Math.pow(10, volDb / 20)));
    const pan = Math.max(-1, Math.min(1, parseFiniteNum(r.pan, 0) / 100));
    const loopRaw = (r.loop_mode ?? r.loopmode ?? 'no_loop').toLowerCase();
    const loopMode: SampleZoneSpec['loopMode'] =
      loopRaw === 'loop_continuous'
        ? 'continuous'
        : loopRaw === 'loop_sustain'
          ? 'sustain'
          : 'none';
    const loopStartRaw = r.loop_start ?? r.loopstart;
    const loopEndRaw = r.loop_end ?? r.loopend;
    const loopStartFrames = loopStartRaw !== undefined ? parseFiniteNum(loopStartRaw, -1) : -1;
    const loopEndFrames = loopEndRaw !== undefined ? parseFiniteNum(loopEndRaw, -1) : -1;

    zones.push({
      id: `sfz-${idx}`,
      loKey,
      hiKey,
      loVel,
      hiVel,
      rootKey,
      tuneCents,
      gain,
      pan,
      loopMode,
      loopStartFrames: loopStartFrames >= 0 ? loopStartFrames : undefined,
      loopEndFrames: loopEndFrames > 0 ? loopEndFrames : undefined,
      attackSec: Math.max(0.003, parseFiniteNum(r.ampeg_attack, 0.004)),
      decaySec: Math.max(0.03, parseFiniteNum(r.ampeg_decay, 1.5)),
      sustainLevel: Math.max(0.001, Math.min(1, parseFiniteNum(r.ampeg_sustain, 100) / 100)),
      releaseSec: Math.max(0.04, parseFiniteNum(r.ampeg_release, 0.28)),
      loadBuffer: (ctx: BaseAudioContext) => {
        let entry = bufferCache.get(sampleFile);
        if (!entry) {
          const p = sampleFile
            .arrayBuffer()
            .then((ab) => ctx.decodeAudioData(ab))
            .catch(() => null);
          entry = { promise: p, bytes: 0 };
          bufferCache.set(sampleFile, entry);
          const captured = entry;
          void p.then((buf) => {
            if (!buf || bufferCache.get(sampleFile) !== captured) return;
            const bufBytes = Math.max(4096, buf.length * buf.numberOfChannels * 4);
            captured.bytes = bufBytes;
            bufferCacheBytes += bufBytes;
            evictSfzCache();
          });
          evictSfzCache();
        } else {
          bufferCache.delete(sampleFile);
          bufferCache.set(sampleFile, entry);
        }
        return entry.promise;
      },
    });
  }

  return {
    id: `${idPrefix}:sfz:${cleanName}`,
    name: cleanName,
    presetName: cleanName,
    format: 'sfz',
    fileName: sfzFile.name,
    isPlayableSample: zones.length > 0,
    zones,
  };
}

export function createAudioFilePreset(
  file: File,
  idPrefix: string
): ParsedInstrumentPreset {
  const cleanName = file.name.replace(/\.(wav|ogg|flac|mp3|aif|aiff)$/i, '').trim();
  let cache: Promise<AudioBuffer | null> | null = null;
  const loadBuffer = (ctx: BaseAudioContext) => {
    if (!cache) {
      cache = file
        .arrayBuffer()
        .then((ab) => ctx.decodeAudioData(ab))
        .catch(() => null);
    }
    return cache;
  };
  return {
    id: `${idPrefix}:audio:${cleanName}`,
    name: cleanName,
    presetName: cleanName,
    format: 'audio',
    fileName: file.name,
    isPlayableSample: true,
    zones: [
      {
        id: 'audio-0',
        loKey: 0,
        hiKey: 127,
        loVel: 0,
        hiVel: 127,
        rootKey: 60,
        tuneCents: 0,
        gain: 1,
        pan: 0,
        loopMode: 'none',
        attackSec: 0.004,
        decaySec: 1.5,
        sustainLevel: 1,
        releaseSec: 0.35,
        loadBuffer,
      },
    ],
  };
}
