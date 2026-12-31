import {
  BinaryInspectionResult,
  Ns4ArchiveEntry,
  OrganParams,
  PianoParams,
  StageProgram,
  SynthParams,
} from '../types/synth';

export interface InspectProgress {
  phase: 'reading-header' | 'reading-zip-directory' | 'extracting-programs' | 'hashing';
  message: string;
  current?: number;
  total?: number;
}

const MAX_FULL_FILE_READ_BYTES = 16 * 1024 * 1024; // 16 MB
const HEADER_SLICE_BYTES = 64 * 1024; // 64 KB
const ZIP_TAIL_WINDOW_BYTES = 66 * 1024; // 64 KB comment max + 22 B EOCD + margin
const MAX_ZIP_CD_BYTES = 32 * 1024 * 1024; // 32 MB safety cap for Central Directory

function formatFileReadError(file: File, err: unknown): Error {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);

  if (name === 'NotReadableError' || /could not be read/i.test(msg)) {
    const sizeGb = (file.size / (1024 * 1024 * 1024)).toFixed(2);
    const sizeInfo = file.size > 1024 * 1024 ? `${sizeGb} GB` : `${file.size.toLocaleString()} bytes`;
    return new Error(
      `NotReadableError ao acessar "${file.name}" (${sizeInfo}): o navegador não conseguiu ler os bytes do arquivo no sistema de arquivos. ` +
        `Causas comuns no Windows/Chrome: (1) pasta Downloads/OneDrive com "Arquivos Sob Demanda" apenas na nuvem — clique com o botão direito no arquivo no Explorer e marque "Sempre manter neste dispositivo" ou copie o .ns4b para C:\\Temp\\; ` +
        `(2) bloqueio temporário pelo Nord Sound Manager ou antivírus; ` +
        `(3) permissão revogada pelo sandbox/iframe após selecionar o arquivo. ` +
        `Alternativa imediata: abra o .ns4b no 7-Zip/WinRAR (ele é um ZIP) e arraste os arquivos .ns4p da pasta Program.`
    );
  }
  return err instanceof Error ? err : new Error(msg || 'Falha desconhecida ao ler arquivo');
}

function readSliceViaFileReader(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('FileReader returned non-ArrayBuffer result'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader failed to read file slice'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

async function readSliceViaStream(blob: Blob): Promise<Uint8Array> {
  const reader = blob.stream().getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readFileSlice(file: File, start: number, end: number): Promise<Uint8Array> {
  const safeStart = Math.max(0, Math.min(start, file.size));
  const safeEnd = Math.max(safeStart, Math.min(end, file.size));
  if (safeStart === safeEnd) return new Uint8Array(0);

  const slice = file.slice(safeStart, safeEnd);

  try {
    const buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  } catch (err1) {
    try {
      return await readSliceViaFileReader(slice);
    } catch {
      try {
        if (typeof slice.stream === 'function') {
          return await readSliceViaStream(slice);
        }
      } catch {
        // Fall through to formatted error from primary read
      }
      throw formatFileReadError(file, err1);
    }
  }
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return 'unavailable-in-context';
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hashBuffer = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function detectFormat(fileName: string, bytes: Uint8Array): string {
  const lower = fileName.toLowerCase();
  const ascii4 = String.fromCharCode(
    bytes[0] ?? 0,
    bytes[1] ?? 0,
    bytes[2] ?? 0,
    bytes[3] ?? 0
  );

  if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
    return 'Windows PE/COFF Executable or Plugin (.exe / .clap / .vst3)';
  }
  if (bytes[0] === 0x7f && ascii4.slice(1) === 'ELF') {
    return 'Linux ELF Binary (.so / .clap)';
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    if (lower.endsWith('.ns4b')) {
      return 'Nord Stage 4 Backup Archive (.ns4b · ZIP Container)';
    }
    return 'ZIP / Backup Archive (.zip / .ns4b)';
  }
  if (ascii4 === 'CBIN' || lower.endsWith('.ns4p') || lower.endsWith('.ns4b') || lower.endsWith('.ns4')) {
    return 'Clavia / Nord Stage 4 CBIN Program Container (.ns4p)';
  }
  if (lower.endsWith('.json')) {
    return 'Nord Stage 4 JSON Patch';
  }
  return 'Generic Binary / Preset File';
}

function computeEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  const sampleLimit = Math.min(bytes.length, 250000);
  for (let i = 0; i < sampleLimit; i++) {
    counts[bytes[i]]++;
  }
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / sampleLimit;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(3));
}

function extractAsciiStrings(bytes: Uint8Array, maxStrings = 36, scanLimitBytes = 512 * 1024): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const scanLimit = Math.min(bytes.length, scanLimitBytes);
  let current = '';

  for (let i = 0; i < scanLimit; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= 3 && current.length <= 64 && /[A-Za-z]/.test(current)) {
        const trimmed = current.trim();
        if (trimmed.length >= 3 && !seen.has(trimmed)) {
          seen.add(trimmed);
          found.push(trimmed);
          if (found.length >= maxStrings) break;
        }
      }
      current = '';
    }
  }
  if (
    found.length < maxStrings &&
    current.length >= 3 &&
    current.length <= 64 &&
    /[A-Za-z]/.test(current)
  ) {
    const trimmed = current.trim();
    if (trimmed.length >= 3 && !seen.has(trimmed)) {
      found.push(trimmed);
    }
  }
  return found;
}

function isReadableLatinCharCode(code: number): boolean {
  return (code >= 32 && code <= 126) || (code >= 192 && code <= 255);
}

function extractUtf16Strings(
  bytes: Uint8Array,
  maxStrings = 48,
  scanLimitBytes = 512 * 1024
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const scanLimit = Math.min(bytes.length, scanLimitBytes);

  for (const littleEndian of [true, false]) {
    for (const align of [0, 1]) {
      let current = '';
      for (let i = align; i + 1 < scanLimit; i += 2) {
        const code = littleEndian
          ? bytes[i] | (bytes[i + 1] << 8)
          : (bytes[i] << 8) | bytes[i + 1];
        if (isReadableLatinCharCode(code)) {
          current += String.fromCharCode(code);
        } else {
          if (current.length >= 4 && current.length <= 64 && /[A-Za-zÀ-ÿ]/.test(current)) {
            const trimmed = current.trim();
            if (trimmed.length >= 4 && /[A-Za-zÀ-ÿ]{2,}/.test(trimmed) && !seen.has(trimmed)) {
              seen.add(trimmed);
              found.push(trimmed);
              if (found.length >= maxStrings) return found;
            }
          }
          current = '';
        }
      }
      if (
        found.length < maxStrings &&
        current.length >= 4 &&
        current.length <= 64 &&
        /[A-Za-zÀ-ÿ]{2,}/.test(current)
      ) {
        const trimmed = current.trim();
        if (trimmed.length >= 4 && !seen.has(trimmed)) {
          seen.add(trimmed);
          found.push(trimmed);
          if (found.length >= maxStrings) return found;
        }
      }
    }
  }
  return found;
}

function extractAllTextStringsSync(
  bytes: Uint8Array,
  maxStrings = 180,
  scanLimitBytes = 1024 * 1024
): string[] {
  const ascii = extractAsciiStrings(bytes, maxStrings, scanLimitBytes);
  const utf16 = extractUtf16Strings(bytes, Math.min(64, maxStrings), Math.min(scanLimitBytes, 512 * 1024));
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const s of [...ascii, ...utf16]) {
    if (!seen.has(s)) {
      seen.add(s);
      merged.push(s);
      if (merged.length >= maxStrings) break;
    }
  }
  return merged;
}

async function tryInflateZlibSlice(slice: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined' || slice.length < 6) return null;
  try {
    const copy = new Uint8Array(slice.byteLength);
    copy.set(slice);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const MAX_OUT = 512 * 1024;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_OUT) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

export async function extractNs4pExtraStringsAsync(bytes: Uint8Array): Promise<string[]> {
  const limit = Math.min(bytes.length - 6, 512 * 1024);
  if (limit <= 0) return [];
  const extra: string[] = [];
  const seen = new Set<string>();
  let attempts = 0;
  for (let i = 0; i < limit && attempts < 12; i++) {
    const cmf = bytes[i];
    const flg = bytes[i + 1];
    // Valid zlib header check: CMF=0x78 and (CMF*256 + FLG) % 31 === 0 and no preset dict
    if (
      cmf === 0x78 &&
      (flg === 0x01 || flg === 0x5e || flg === 0x9c || flg === 0xda) &&
      ((cmf << 8) + flg) % 31 === 0
    ) {
      attempts++;
      const inflated = await tryInflateZlibSlice(bytes.subarray(i, Math.min(bytes.length, i + 256 * 1024)));
      if (inflated && inflated.length >= 8) {
        for (const s of extractAllTextStringsSync(inflated, 96, 256 * 1024)) {
          if (!seen.has(s)) {
            seen.add(s);
            extra.push(s);
          }
        }
        if (extra.length >= 120) break;
      }
    }
  }
  return extra;
}

function buildHexPreview(bytes: Uint8Array, maxBytes = 192): string[] {
  const lines: string[] = [];
  const limit = Math.min(bytes.length, maxBytes);
  for (let offset = 0; offset < limit; offset += 16) {
    const slice = bytes.slice(offset, Math.min(offset + 16, limit));
    const addr = offset.toString(16).padStart(4, '0').toUpperCase();
    const hex = Array.from(slice)
      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
      .join(' ')
      .padEnd(47, ' ');
    const ascii = Array.from(slice)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('');
    lines.push(`${addr}  ${hex}  |${ascii}|`);
  }
  return lines;
}

function classifyZipEntryKind(path: string): Ns4ArchiveEntry['kind'] {
  const lower = path.toLowerCase();
  if (lower.endsWith('.ns4p') || lower.endsWith('.ns4')) return 'program';
  if (lower.endsWith('.ns4s')) return 'synth';
  if (lower.endsWith('.ns4o')) return 'organ';
  if (lower.endsWith('.npno')) return 'piano';
  if (lower.endsWith('.nsmp4') || lower.endsWith('.nsmp3') || lower.endsWith('.nsmp')) return 'sample';
  return 'other';
}

function decodeZipString(bytes: Uint8Array, utf8: boolean): string {
  try {
    return new TextDecoder(utf8 ? 'utf-8' : 'latin1').decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

export async function parseZipCentralDirectoryFromFile(file: File): Promise<Ns4ArchiveEntry[]> {
  if (file.size < 22) return [];

  const tailWindow = Math.min(file.size, ZIP_TAIL_WINDOW_BYTES);
  const tailOffset = file.size - tailWindow;
  const tailBytes = await readFileSlice(file, tailOffset, file.size);
  const tailView = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);

  let eocdPos = -1;
  for (let pos = tailBytes.length - 22; pos >= 0; pos--) {
    if (
      tailBytes[pos] === 0x50 &&
      tailBytes[pos + 1] === 0x4b &&
      tailBytes[pos + 2] === 0x05 &&
      tailBytes[pos + 3] === 0x06
    ) {
      const commentLen = tailView.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === tailBytes.length) {
        eocdPos = pos;
        break;
      }
      if (eocdPos === -1 && pos + 22 + commentLen <= tailBytes.length) {
        eocdPos = pos;
      }
    }
  }

  if (eocdPos === -1) return [];

  let entriesCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);

  // Check for ZIP64 EOCD Locator immediately preceding EOCD
  if (
    eocdPos >= 20 &&
    tailBytes[eocdPos - 20] === 0x50 &&
    tailBytes[eocdPos - 19] === 0x4b &&
    tailBytes[eocdPos - 18] === 0x06 &&
    tailBytes[eocdPos - 17] === 0x07
  ) {
    const zip64EocdOffset = Number(tailView.getBigUint64(eocdPos - 12, true));
    if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= file.size) {
      const z64 = await readFileSlice(file, zip64EocdOffset, zip64EocdOffset + 56);
      const z64View = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
      if (z64View.getUint32(0, true) === 0x06064b50) {
        if (entriesCount === 0xffff) {
          entriesCount = Number(z64View.getBigUint64(32, true));
        }
        if (cdSize === 0xffffffff) {
          cdSize = Number(z64View.getBigUint64(40, true));
        }
        if (cdOffset === 0xffffffff) {
          cdOffset = Number(z64View.getBigUint64(48, true));
        }
      }
    }
  }

  if (cdSize <= 0 || cdSize > MAX_ZIP_CD_BYTES || cdOffset < 0 || cdOffset + cdSize > file.size) {
    return [];
  }

  const cdBytes = await readFileSlice(file, cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const entries: Ns4ArchiveEntry[] = [];

  let offset = 0;
  while (offset + 46 <= cdBytes.length) {
    const sig = cdView.getUint32(offset, true);
    if (sig !== 0x02014b50) break;

    const flags = cdView.getUint16(offset + 8, true);
    const compressionMethod = cdView.getUint16(offset + 10, true);
    let compressedSize = cdView.getUint32(offset + 20, true);
    let uncompressedSize = cdView.getUint32(offset + 24, true);
    const fileNameLen = cdView.getUint16(offset + 28, true);
    const extraLen = cdView.getUint16(offset + 30, true);
    const commentLen = cdView.getUint16(offset + 32, true);
    let localHeaderOffset = cdView.getUint32(offset + 42, true);

    const nameStart = offset + 46;
    const extraStart = nameStart + fileNameLen;
    const nextOffset = extraStart + extraLen + commentLen;
    if (nextOffset > cdBytes.length) break;

    // Resolve ZIP64 extra field (header ID 0x0001) if needed
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let exPos = extraStart;
      const exEnd = extraStart + extraLen;
      while (exPos + 4 <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const fieldSize = cdView.getUint16(exPos + 2, true);
        if (headerId === 0x0001 && exPos + 4 + fieldSize <= exEnd) {
          let cursor = exPos + 4;
          if (uncompressedSize === 0xffffffff && cursor + 8 <= exPos + 4 + fieldSize) {
            uncompressedSize = Number(cdView.getBigUint64(cursor, true));
            cursor += 8;
          }
          if (compressedSize === 0xffffffff && cursor + 8 <= exPos + 4 + fieldSize) {
            compressedSize = Number(cdView.getBigUint64(cursor, true));
            cursor += 8;
          }
          if (localHeaderOffset === 0xffffffff && cursor + 8 <= exPos + 4 + fieldSize) {
            localHeaderOffset = Number(cdView.getBigUint64(cursor, true));
          }
          break;
        }
        exPos += 4 + fieldSize;
      }
    }

    const path = decodeZipString(
      cdBytes.subarray(nameStart, nameStart + fileNameLen),
      Boolean(flags & 0x0800)
    );

    if (!path.endsWith('/') && !path.startsWith('__MACOSX/')) {
      const slashIdx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      const fileName = slashIdx >= 0 ? path.slice(slashIdx + 1) : path;
      entries.push({
        path,
        fileName,
        kind: classifyZipEntryKind(path),
        compressedSize,
        uncompressedSize,
        compressionMethod,
        localHeaderOffset,
      });
    }

    offset = nextOffset;
  }

  return entries;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream não suportado neste navegador para descompactar entradas deflate.');
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

async function extractZipEntryBytes(file: File, entry: Ns4ArchiveEntry): Promise<Uint8Array> {
  const lhBase = entry.localHeaderOffset;
  const approxReadSize = 30 + entry.fileName.length + 512 + entry.compressedSize;
  const chunk = await readFileSlice(file, lhBase, lhBase + approxReadSize);
  if (chunk.length < 30) {
    throw new Error(`Cabeçalho local ZIP inválido para ${entry.fileName}`);
  }
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new Error(`Assinatura local PK\\x03\\x04 ausente em ${entry.fileName}`);
  }

  const lhNameLen = view.getUint16(26, true);
  const lhExtraLen = view.getUint16(28, true);
  const dataOffsetInEntry = 30 + lhNameLen + lhExtraLen;

  let compressedBytes: Uint8Array;
  if (dataOffsetInEntry + entry.compressedSize <= chunk.length) {
    compressedBytes = chunk.subarray(dataOffsetInEntry, dataOffsetInEntry + entry.compressedSize);
  } else {
    const absStart = lhBase + dataOffsetInEntry;
    compressedBytes = await readFileSlice(file, absStart, absStart + entry.compressedSize);
  }

  if (entry.compressionMethod === 0) {
    return compressedBytes;
  }
  if (entry.compressionMethod === 8) {
    return inflateRawBytes(compressedBytes);
  }
  throw new Error(`Método de compressão ZIP (${entry.compressionMethod}) não suportado em ${entry.fileName}`);
}

function parseProgramIdentity(pathOrName: string, index: number): { id: string; name: string; slotIndex: number } {
  const slashIdx = Math.max(pathOrName.lastIndexOf('/'), pathOrName.lastIndexOf('\\'));
  const baseWithExt = slashIdx >= 0 ? pathOrName.slice(slashIdx + 1) : pathOrName;
  const base = baseWithExt.replace(/\.(ns4p|ns4b|ns4)$/i, '').trim();

  // Common Nord Stage 4 filename formats:
  // "A11 White Grand", "A-11 Royal Grand", "B:34 Studio Rhodes", "001 - Piano"
  const bankSlotMatch = base.match(/^([A-Ha-h])[:\-_ ]?([1-8])([1-8])[\s\-_.:]*(.+)$/);
  if (bankSlotMatch) {
    const bank = bankSlotMatch[1].toUpperCase();
    const page = bankSlotMatch[2];
    const slot = bankSlotMatch[3];
    const cleanName = bankSlotMatch[4].trim();
    const bankNum = bank.charCodeAt(0) - 65;
    const slotIndex = bankNum * 64 + (Number(page) - 1) * 8 + Number(slot);
    return {
      id: `${bank}:${page}${slot}`,
      name: cleanName.slice(0, 24) || base.slice(0, 24),
      slotIndex,
    };
  }

  const numPrefixMatch = base.match(/^(\d{1,3})[\s\-_.:]+(.+)$/);
  if (numPrefixMatch) {
    const num = Number(numPrefixMatch[1]);
    return {
      id: `NS4-${String(num).padStart(3, '0')}`,
      name: numPrefixMatch[2].trim().slice(0, 24) || base.slice(0, 24),
      slotIndex: num || index + 1,
    };
  }

  return {
    id: `NS4-${String(index + 1).padStart(3, '0')}`,
    name: base.slice(0, 24) || `Program ${index + 1}`,
    slotIndex: index + 1,
  };
}

function isGenericNs4pFileName(name: string): boolean {
  return /^(program|patch|preset|sound|backup|untitled|new|ns4p|test|\d+|ns4-\d+)$/i.test(name.trim());
}

function pickEmbeddedProgramName(strings: string[]): string | null {
  for (const raw of strings) {
    const s = raw.trim();
    if (s.length < 4 || s.length > 32) continue;
    if (/^(CBIN|4n4p|ns4p|nsp4|s4pr|nord|clavia|head|data|prog|body|meta|ctrl|fx|zone|slot)$/i.test(s)) continue;
    if (/\.(npno|nsmp4?|ns4p|ns4s|ns4o|sf2|sf3|sfz|wav)$/i.test(s)) continue;
    if (!/^[A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9 _\-.#()/+]*$/.test(s)) continue;
    if (!/[A-Za-zÀ-ÿ]{3,}/.test(s)) continue;
    return s.slice(0, 24).trim();
  }
  return null;
}

function detectPianoModel(textBlob: string): PianoParams['model'] | null {
  if (/white grand/i.test(textBlob)) return 'White Grand';
  if (/imperial/i.test(textBlob)) return 'Imperial Grand';
  if (/royal|velvet|silver|lady d|italian|studio grand|stockholm|grand/i.test(textBlob)) return 'White Grand';
  if (/upright|bambino|black upright|amber|mellow|rain piano/i.test(textBlob)) return 'Studio Upright';
  if (/rhodes|suitcase|sparkle|nefertiti|ep[1-8]\b|mk\s?[125]/i.test(textBlob)) return 'Rhodes EP';
  if (/wurl|wurli|200a/i.test(textBlob)) return 'Wurlitzer';
  if (/clav|d6\b/i.test(textBlob)) return 'Clavinet';
  if (/dx7|digital|mks|cp80|epiano/i.test(textBlob)) return 'Digital Piano';
  return null;
}

function detectOrganModel(textBlob: string): OrganParams['model'] | null {
  if (/b3\s*bass/i.test(textBlob)) return 'B3 Bass';
  if (/b3|hammond|drawbar|gospel|rock org/i.test(textBlob)) return 'B3';
  if (/vox|continental/i.test(textBlob)) return 'Vox';
  if (/farfisa/i.test(textBlob)) return 'Farfisa';
  if (/pipe|church|cathedral|principal/i.test(textBlob)) return 'Pipe 1';
  if (/organ/i.test(textBlob)) return 'B3';
  return null;
}

function detectSynthProfile(textBlob: string): {
  detected: boolean;
  waveform: SynthParams['waveform'];
  cutoff: number;
  attack: number;
  release: number;
} {
  if (/bell|fm|marimba|kalimba|celesta|tine|chime|glock/i.test(textBlob)) {
    return { detected: true, waveform: 'FM Bell', cutoff: 8200, attack: 0.005, release: 1.1 };
  }
  if (/pad|string|choir|warm|sweep|atmosphere|ambient|mellotron/i.test(textBlob)) {
    return { detected: true, waveform: 'Supersaw', cutoff: 2600, attack: 0.28, release: 1.4 };
  }
  if (/brass|horn|poly|jump|saw|supersaw|trance/i.test(textBlob)) {
    return { detected: true, waveform: 'Supersaw', cutoff: 4200, attack: 0.025, release: 0.45 };
  }
  if (/bass|sub|moog|mini|acid/i.test(textBlob)) {
    return { detected: true, waveform: 'Saw', cutoff: 1100, attack: 0.008, release: 0.25 };
  }
  if (/lead|solo|square|sync|pluck|arp/i.test(textBlob)) {
    return { detected: true, waveform: 'Square', cutoff: 3400, attack: 0.01, release: 0.35 };
  }
  if (/synth|sample|nsmp/i.test(textBlob)) {
    return { detected: true, waveform: 'Supersaw', cutoff: 3600, attack: 0.02, release: 0.5 };
  }
  return { detected: false, waveform: 'Supersaw', cutoff: 3500, attack: 0.02, release: 0.5 };
}

export function extractNs4pSampleReferences(
  bytes: Uint8Array,
  sourcePath = '',
  extraStrings: string[] = []
): string[] {
  const strings = [
    ...extractAllTextStringsSync(bytes, 180, Math.min(bytes.length, 1024 * 1024)),
    ...extraStrings,
  ];
  const refs = new Set<string>();
  const pathBase = sourcePath.split(/[\\/]/).pop()?.replace(/\.(ns4p|ns4b|ns4)$/i, '').trim() ?? '';
  const cleanedPathBase = pathBase
    .replace(/^[A-Ha-h][:\-_ ]?[1-8][1-8][\s\-_.:]+/, '')
    .replace(/^\d{1,3}[\s\-_.:]+/, '')
    .trim();
  if (cleanedPathBase.length >= 3) refs.add(cleanedPathBase);
  if (pathBase.length >= 3) refs.add(pathBase);

  for (const s of strings) {
    if (/^(CBIN|4n4p|ns4p|nsp4|s4pr)$/i.test(s)) continue;
    if (/^[A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9 _\-.#()]{2,56}$/.test(s)) {
      if (
        /\.(npno|nsmp4?|sf2|sf3|sfz)/i.test(s) ||
        /grand|upright|rhodes|wurli|clav|dx7|cp80|ep\d|b3|vox|farfisa|pipe|string|brass|horn|pad|choir|bell|flute|cello|violin|guitar|bass|lead|pluck|mellotron|accord|marimba|kalimba|organ|suit|velvet|royal|imperial|silver|amber|white|italian|sparkle|nefertiti|cathedral/i.test(
          s
        )
      ) {
        refs.add(s.replace(/\.(npno|nsmp4?|sf2|sf3|sfz)$/i, '').trim());
      }
    }
  }
  return Array.from(refs).slice(0, 24);
}

export async function extractNs4pSampleReferencesAsync(
  bytes: Uint8Array,
  sourcePath = ''
): Promise<string[]> {
  const extraStrings = await extractNs4pExtraStringsAsync(bytes);
  return extractNs4pSampleReferences(bytes, sourcePath, extraStrings);
}

export async function parseNs4pBytesToProgramAsync(
  bytes: Uint8Array,
  sourcePath: string,
  index = 0
): Promise<{ program: StageProgram; refs: string[]; extraStrings: string[] }> {
  const extraStrings = await extractNs4pExtraStringsAsync(bytes);
  const program = parseNs4pBytesToProgram(bytes, sourcePath, index, extraStrings);
  const refs = extractNs4pSampleReferences(bytes, sourcePath, extraStrings);
  return { program, refs, extraStrings };
}

export function parseNs4pBytesToProgram(
  bytes: Uint8Array,
  sourcePath: string,
  index = 0,
  extraStrings: string[] = []
): StageProgram {
  const baseStrings = extractAllTextStringsSync(bytes, 180, Math.min(bytes.length, 1024 * 1024));
  const strings = Array.from(new Set([...baseStrings, ...extraStrings])).slice(0, 220);
  const identity = parseProgramIdentity(sourcePath, index);
  const embeddedName = isGenericNs4pFileName(identity.name) ? pickEmbeddedProgramName(strings) : null;
  const id = identity.id;
  const name = embeddedName || identity.name;
  const slotIndex = identity.slotIndex;
  const textBlob = `${sourcePath} ${name} ${strings.join(' ')}`;

  const pianoModel = detectPianoModel(textBlob);
  const organModel = detectOrganModel(textBlob);
  const synthProfile = detectSynthProfile(textBlob);

  // Determine primary category matching ProgramBankGrid filters:
  // 'Acoustic' | 'Electric Piano' | 'Organ' | 'Synth' | 'Performance'
  let category = 'Performance';
  const hasMultiple =
    [Boolean(pianoModel), Boolean(organModel), synthProfile.detected].filter(Boolean).length >= 2 ||
    /split|layer|dual|perf/i.test(textBlob);

  if (!hasMultiple) {
    if (pianoModel === 'Rhodes EP' || pianoModel === 'Wurlitzer' || pianoModel === 'Clavinet' || pianoModel === 'Digital Piano') {
      category = 'Electric Piano';
    } else if (pianoModel) {
      category = 'Acoustic';
    } else if (organModel) {
      category = 'Organ';
    } else if (synthProfile.detected) {
      category = 'Synth';
    }
  }

  // Fallback: if no engine keyword matched at all, enable Piano A + Synth A so it plays immediately
  const enablePiano = Boolean(pianoModel) || (!organModel && !synthProfile.detected);
  const enableOrgan = Boolean(organModel);
  const enableSynth = synthProfile.detected || (!pianoModel && !organModel);

  const sampleRefs = strings
    .filter((s) => !/^(CBIN|4n4p|ns4p|nsp4|s4pr)$/i.test(s) && s.length >= 4)
    .slice(0, 6)
    .join(', ');

  return {
    id,
    slotIndex,
    favorite: index < 16,
    name,
    category,
    description: `Importado de ${sourcePath} (${bytes.length.toLocaleString()} bytes · CBIN mapeado para Nord Stage 4${sampleRefs ? ` · refs: ${sampleRefs}` : ''})`,
    bpm: 120,
    scene: 1,
    midiRouting: 'OmniSplit',
    splitPoints: [54, 66, 78],
    splitCrossfade: 'Small',
    masterLevel: 0.78,
    masterCompThreshold: -12,
    masterCompRatio: 1.0,
    layers: {
      organA: {
        id: 'organA',
        label: 'Organ A',
        shortLabel: 'ORG A',
        engine: 'organ',
        midiChannel: 1,
        enabled: enableOrgan,
        level: 0.72,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        organ: {
          model: organModel ?? 'B3',
          drawbars: [8, 8, 8, 4, 0, 0, 0, 0, 3],
          percussion: '3rd',
          percFast: true,
          keyClick: 0.7,
          rotarySpeed: 'Slow',
          rotaryEnabled: true,
          vibratoMode: 'C3',
          vibratoOn: organModel === 'B3' || organModel === 'B3 Bass',
        },
      },
      organB: {
        id: 'organB',
        label: 'Organ B',
        shortLabel: 'ORG B',
        engine: 'organ',
        midiChannel: 2,
        enabled: false,
        level: 0.5,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        organ: {
          model: 'Vox',
          drawbars: [4, 0, 8, 6, 0, 5, 0, 3, 4],
          percussion: 'Off',
          percFast: false,
          keyClick: 0.5,
          rotarySpeed: 'Stop',
          rotaryEnabled: false,
        },
      },
      pianoA: {
        id: 'pianoA',
        label: 'Piano A',
        shortLabel: 'PNO A',
        engine: 'piano',
        midiChannel: 3,
        enabled: enablePiano,
        level: 0.84,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        customInstrument: enablePiano
          ? {
              id: `ns4p:${id}:pianoA`,
              name: pianoModel ?? name,
              presetName: name,
              format: 'ns4p',
              fileName: sourcePath.split(/[\\/]/).pop() || `${name}.ns4p`,
              zoneCount: 0,
            }
          : null,
        piano: {
          model: pianoModel ?? 'White Grand',
          timbre: pianoModel === 'Rhodes EP' || pianoModel === 'Clavinet' ? 'Bright' : 'Mid',
          brightness: pianoModel === 'Studio Upright' ? 0.65 : 0.78,
          stringResonance: pianoModel === 'White Grand' || pianoModel === 'Imperial Grand' ? 0.8 : 0.35,
          releaseNoise: 0.4,
          decay: 2.5,
          softRelease: true,
          unison: 1,
          touch: 'Medium',
          dynComp: 1,
        },
      },
      pianoB: {
        id: 'pianoB',
        label: 'Piano B',
        shortLabel: 'PNO B',
        engine: 'piano',
        midiChannel: 4,
        enabled: false,
        level: 0.5,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        piano: {
          model: 'Rhodes EP',
          timbre: 'Bright',
          brightness: 0.85,
          stringResonance: 0.3,
          releaseNoise: 0.2,
          decay: 2.0,
        },
      },
      synthA: {
        id: 'synthA',
        label: 'Synth A',
        shortLabel: 'SYN A',
        engine: 'synth',
        midiChannel: 5,
        enabled: enableSynth,
        level: enablePiano ? 0.56 : 0.78,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        customInstrument: enableSynth
          ? {
              id: `ns4p:${id}:synthA`,
              name,
              presetName: name,
              format: 'ns4p',
              fileName: sourcePath.split(/[\\/]/).pop() || `${name}.ns4p`,
              zoneCount: 0,
            }
          : null,
        synth: {
          waveform: synthProfile.waveform,
          sampleName: name,
          cutoff: synthProfile.cutoff,
          resonance: 1.5,
          envAmount: 0.4,
          detune: 14,
          attack: synthProfile.attack,
          decay: 0.6,
          sustain: 0.7,
          release: synthProfile.release,
          filterType: 'LP24',
          voiceMode: 'Poly',
          vibrato: 'Wheel',
          lfoDest: 'Filter',
          lfoRate: 4.5,
          lfoAmount: 0.22,
        },
      },
      synthB: {
        id: 'synthB',
        label: 'Synth B',
        shortLabel: 'SYN B',
        engine: 'synth',
        midiChannel: 6,
        enabled: false,
        level: 0.5,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        synth: {
          waveform: 'Square',
          cutoff: 2000,
          resonance: 2.0,
          envAmount: 0.5,
          detune: 5,
          attack: 0.01,
          decay: 0.4,
          sustain: 0.5,
          release: 0.3,
        },
      },
      synthC: {
        id: 'synthC',
        label: 'Synth C',
        shortLabel: 'SYN C',
        engine: 'synth',
        midiChannel: 7,
        enabled: false,
        level: 0.5,
        pan: 0,
        octave: 0,
        zone: 'All',
        outputBus: '1-2',
        synth: {
          waveform: 'FM Bell',
          cutoff: 8000,
          resonance: 1.0,
          envAmount: 0.2,
          detune: 2,
          attack: 0.005,
          decay: 1.2,
          sustain: 0.1,
          release: 1.0,
        },
      },
    },
    fx: {
      mod1: { enabled: pianoModel === 'Rhodes EP', type: 'Tremolo', rate: 3.5, amount: 0.3 },
      mod2: { enabled: false, type: 'Chorus', rate: 1.2, depth: 0.5, mix: 0.4 },
      ampEq: { enabled: Boolean(organModel || pianoModel === 'Rhodes EP'), model: 'Twin', drive: 0.2, bass: 1, mid: 2, treble: 2 },
      delay: { enabled: synthProfile.detected, sync: true, division: '1/8', timeMs: 320, feedback: 0.35, lpFilter: 6000, pingPong: true, mix: 0.22 },
      reverb: { enabled: true, type: 'Stage', size: 0.65, damp: 0.4, tone: 'Bright', mix: 0.28 },
    },
  };
}

export async function inspectPresetOrBinaryFile(
  file: File,
  onProgress?: (progress: InspectProgress) => void
): Promise<BinaryInspectionResult> {
  onProgress?.({
    phase: 'reading-header',
    message: `Lendo cabeçalho de ${file.name}...`,
  });

  // Always start with a small slice (64 KB) so multi-GB .ns4b files never allocate full RAM
  const headerBytes = await readFileSlice(file, 0, Math.min(file.size, HEADER_SLICE_BYTES));
  const lowerName = file.name.toLowerCase();
  const isSmallFile = file.size <= MAX_FULL_FILE_READ_BYTES;

  let fullOrSampledBytes = headerBytes;
  let sha256Scope: BinaryInspectionResult['sha256Scope'] = 'sampled-header-tail';

  if (isSmallFile && file.size > headerBytes.length) {
    fullOrSampledBytes = await readFileSlice(file, 0, file.size);
    sha256Scope = 'full';
  } else if (isSmallFile) {
    sha256Scope = 'full';
  }

  const magicHex = Array.from(headerBytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');

  let parsedPatch: StageProgram | null = null;
  let archiveEntries: Ns4ArchiveEntry[] | undefined;
  let extractedPrograms: StageProgram[] | undefined;
  let archiveSummary: BinaryInspectionResult['archiveSummary'];
  let extraStrings: string[] = [];

  const isZipMagic = headerBytes[0] === 0x50 && headerBytes[1] === 0x4b;

  if (lowerName.endsWith('.json')) {
    try {
      const jsonBytes = isSmallFile ? fullOrSampledBytes : await readFileSlice(file, 0, Math.min(file.size, MAX_FULL_FILE_READ_BYTES));
      const text = new TextDecoder().decode(jsonBytes);
      const parsed = JSON.parse(text) as StageProgram;
      if (parsed && parsed.layers && parsed.fx && parsed.splitPoints) {
        parsedPatch = parsed;
      }
    } catch {
      parsedPatch = null;
    }
  } else if (isZipMagic || lowerName.endsWith('.ns4b') || lowerName.endsWith('.zip')) {
    onProgress?.({
      phase: 'reading-zip-directory',
      message: `Lendo diretório central ZIP (.ns4b) sem carregar samples na RAM...`,
    });
    const cdEntries = await parseZipCentralDirectoryFromFile(file);
    if (cdEntries.length > 0) {
      archiveEntries = cdEntries;
      const programEntries = cdEntries
        .filter((e) => e.kind === 'program')
        .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));

      archiveSummary = {
        totalEntries: cdEntries.length,
        programCount: programEntries.length,
        synthPresetCount: cdEntries.filter((e) => e.kind === 'synth').length,
        organPresetCount: cdEntries.filter((e) => e.kind === 'organ').length,
        pianoSampleCount: cdEntries.filter((e) => e.kind === 'piano').length,
        synthSampleCount: cdEntries.filter((e) => e.kind === 'sample').length,
      };

      const extracted: StageProgram[] = [];
      const totalPrograms = programEntries.length;
      for (let i = 0; i < totalPrograms; i++) {
        const entry = programEntries[i];
        if (i === 0 || i % 15 === 0 || i === totalPrograms - 1) {
          onProgress?.({
            phase: 'extracting-programs',
            message: `Extraindo programas .ns4p (${i + 1}/${totalPrograms})...`,
            current: i + 1,
            total: totalPrograms,
          });
        }
        try {
          const entryBytes = await extractZipEntryBytes(file, entry);
          const { program: prog } = await parseNs4pBytesToProgramAsync(entryBytes, entry.path, i);
          extracted.push(prog);
        } catch {
          // Even if an individual entry uses an unsupported compression method, still register metadata
          extracted.push(parseNs4pBytesToProgram(new Uint8Array(0), entry.path, i));
        }
      }

      extractedPrograms = extracted;
      parsedPatch = extracted[0] ?? null;
      extraStrings = cdEntries.slice(0, 36).map((e) => e.fileName);
    } else if (lowerName.endsWith('.ns4b')) {
      // Non-ZIP .ns4b fallback: inspect header metadata only
      const parsed = await parseNs4pBytesToProgramAsync(headerBytes, file.name, 0);
      parsedPatch = parsed.program;
      extraStrings = parsed.extraStrings;
    }
  } else if (
    lowerName.endsWith('.ns4p') ||
    lowerName.endsWith('.ns4') ||
    (headerBytes[0] === 0x43 &&
      headerBytes[1] === 0x42 &&
      headerBytes[2] === 0x49 &&
      headerBytes[3] === 0x4e)
  ) {
    const parsed = await parseNs4pBytesToProgramAsync(fullOrSampledBytes, file.name, 0);
    parsedPatch = parsed.program;
    extraStrings = parsed.extraStrings;
  }

  onProgress?.({
    phase: 'hashing',
    message: isSmallFile ? 'Calculando SHA-256...' : 'Calculando SHA-256 do cabeçalho e índice...',
  });

  let hashInput = fullOrSampledBytes;
  if (!isSmallFile) {
    const tailLen = Math.min(file.size, HEADER_SLICE_BYTES);
    const tailBytes = await readFileSlice(file, file.size - tailLen, file.size);
    const combined = new Uint8Array(headerBytes.length + tailBytes.length);
    combined.set(headerBytes, 0);
    combined.set(tailBytes, headerBytes.length);
    hashInput = combined;
  }

  const sha256 = await computeSha256Hex(hashInput);
  const headerStrings = extractAllTextStringsSync(fullOrSampledBytes, 48, 256 * 1024);
  const mergedStrings =
    extraStrings.length > 0
      ? Array.from(new Set([...extraStrings, ...headerStrings])).slice(0, 48)
      : headerStrings;

  return {
    fileName: file.name,
    fileSize: file.size,
    sha256,
    sha256Scope,
    magicHex,
    detectedFormat: detectFormat(file.name, headerBytes),
    hexPreview: buildHexPreview(headerBytes),
    extractedStrings: mergedStrings,
    entropyBitsPerByte: computeEntropy(fullOrSampledBytes),
    parsedPatch,
    archiveEntries,
    extractedPrograms,
    archiveSummary,
  };
}

export const REPO_REFERENCE_DATA = {
  repoUrl: 'https://github.com/rotozzi09/Nord',
  archiveVersion: 'nd-matrix-1 v0.1.8 (windows-x86_64)',
  license: 'PolyForm Noncommercial 1.0.0',
  binariesInArchive: [
    { name: 'nd-matrix-1.exe', size: '11.57 MB', role: 'Standalone GUI (Audio + MIDI)' },
    { name: 'nd-matrix-1-standalone.exe', size: '12.89 MB', role: 'Standalone Host of Plugin Build' },
    { name: 'nd-matrix-1.clap', size: '11.47 MB', role: 'CLAP Instrument Plugin' },
    { name: 'ns4.exe', size: '3.35 MB', role: 'CLI Tool (inspect presets, offline render, bench)' },
  ],
  specs: {
    engines: '3 Engines (Organ, Piano, Synth) across 7 independent layers',
    paramsCount: '811 automated plugin parameters in native Rust/nih-plug build',
    midiModes: 'OmniSplit (4-Zone Keybed Split Router) & MultitimbralPerLayer (Ch 1–7)',
    outputs: 'Main Stereo 1-2 + Aux 3-4 routing',
  },
};
