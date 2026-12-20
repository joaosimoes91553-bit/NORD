import { LayerId, OrganParams } from '../types/synth';

export type LibraryCategoryId = 'PIANO' | 'OUTROS INSTRUMENTOS' | 'SYNTH';
export type LibrarySectionEngine = 'piano' | 'organ' | 'synth' | 'program';

export interface LibrarySubcategoryDef {
  id: string;
  label: string;
  category: LibraryCategoryId;
  sectionEngine: LibrarySectionEngine;
}

export const LIBRARY_CATEGORY_TREE: Array<{
  id: LibraryCategoryId;
  label: string;
  accent: string;
  subcategories: LibrarySubcategoryDef[];
}> = [
  {
    id: 'PIANO',
    label: 'PIANO',
    accent: '#2FD0B8',
    subcategories: [
      { id: 'PIANO/Clavinet', label: 'Clavinet', category: 'PIANO', sectionEngine: 'piano' },
      { id: 'PIANO/Digital', label: 'Digital', category: 'PIANO', sectionEngine: 'piano' },
      { id: 'PIANO/Electric', label: 'Electric', category: 'PIANO', sectionEngine: 'piano' },
      { id: 'PIANO/Grand', label: 'Grand', category: 'PIANO', sectionEngine: 'piano' },
      { id: 'PIANO/Misc', label: 'Misc', category: 'PIANO', sectionEngine: 'piano' },
      { id: 'PIANO/Upright', label: 'Upright', category: 'PIANO', sectionEngine: 'piano' },
    ],
  },
  {
    id: 'OUTROS INSTRUMENTOS',
    label: 'OUTROS INSTRUMENTOS',
    accent: '#F0A63C',
    subcategories: [
      { id: 'OUTROS INSTRUMENTOS/Accordion Harm', label: 'Accordion Harm', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Bass', label: 'Bass', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Brass Ensemble', label: 'Brass Ensemble', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Brass Solo', label: 'Brass Solo', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Choir', label: 'Choir', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Guitar Plucked', label: 'Guitar Plucked', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Mellotron', label: 'Mellotron', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Orchestral', label: 'Orchestral', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Organ', label: 'Organ', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'organ' },
      { id: 'OUTROS INSTRUMENTOS/Percussion Tuned', label: 'Percussion Tuned', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Strings Analog', label: 'Strings Analog', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Strings Ensemble', label: 'Strings Ensemble', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Strings Solo', label: 'Strings Solo', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Wind Ensemble', label: 'Wind Ensemble', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
      { id: 'OUTROS INSTRUMENTOS/Wind Solo', label: 'Wind Solo', category: 'OUTROS INSTRUMENTOS', sectionEngine: 'synth' },
    ],
  },
  {
    id: 'SYNTH',
    label: 'SYNTH',
    accent: '#9A87FF',
    subcategories: [
      { id: 'SYNTH/Strings', label: 'Strings', category: 'SYNTH', sectionEngine: 'synth' },
      { id: 'SYNTH/Pads', label: 'Pads', category: 'SYNTH', sectionEngine: 'synth' },
      { id: 'SYNTH/Leads', label: 'Leads', category: 'SYNTH', sectionEngine: 'synth' },
      { id: 'SYNTH/Plucks', label: 'Plucks', category: 'SYNTH', sectionEngine: 'synth' },
      { id: 'SYNTH/Basses', label: 'Basses', category: 'SYNTH', sectionEngine: 'synth' },
    ],
  },
];

export interface InternalLibraryEntry {
  id: string;
  name: string;
  fileName: string;
  relPath: string;
  format: 'npno' | 'nsmp' | 'nsmp3' | 'nsmp4' | 'ns4p' | 'sf2' | 'sf3' | 'sfz' | 'wav' | 'ogg' | 'flac' | 'mp3' | 'aif' | 'organ-native';
  category: LibraryCategoryId;
  subcategory: string;
  subcategoryId: string;
  sectionEngine: LibrarySectionEngine;
  size: number;
  source: 'bundled' | 'electron-fs' | 'web-handle' | 'web-files' | 'native-organ';
  url?: string;
  folderPath?: string;
  file?: File;
  fileHandle?: FileSystemFileHandle;
  organPreset?: {
    model: OrganParams['model'];
    drawbars: OrganParams['drawbars'];
    percussion: OrganParams['percussion'];
    vibratoOn: boolean;
    rotaryEnabled: boolean;
  };
}

export const NATIVE_ORGAN_LIBRARY_ENTRIES: InternalLibraryEntry[] = [
  {
    id: 'native-organ:B3',
    name: 'Tonewheel B3 Classic',
    fileName: 'B3 Classic',
    relPath: 'OUTROS INSTRUMENTOS/Organ/B3 Classic',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'B3',
      drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 3],
      percussion: '3rd',
      vibratoOn: true,
      rotaryEnabled: true,
    },
  },
  {
    id: 'native-organ:B3-Gospel',
    name: 'B3 Full Gospel',
    fileName: 'B3 Full Gospel',
    relPath: 'OUTROS INSTRUMENTOS/Organ/B3 Full Gospel',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'B3',
      drawbars: [8, 8, 8, 6, 4, 4, 4, 4, 8],
      percussion: '2nd',
      vibratoOn: true,
      rotaryEnabled: true,
    },
  },
  {
    id: 'native-organ:Vox',
    name: 'Vox Continental',
    fileName: 'Vox Continental',
    relPath: 'OUTROS INSTRUMENTOS/Organ/Vox Continental',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'Vox',
      drawbars: [0, 0, 8, 6, 4, 6, 0, 2, 0],
      percussion: 'Off',
      vibratoOn: true,
      rotaryEnabled: true,
    },
  },
  {
    id: 'native-organ:Farfisa',
    name: 'Farfisa Compact',
    fileName: 'Farfisa Compact',
    relPath: 'OUTROS INSTRUMENTOS/Organ/Farfisa Compact',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'Farfisa',
      drawbars: [8, 8, 4, 8, 0, 4, 0, 0, 4],
      percussion: 'Off',
      vibratoOn: false,
      rotaryEnabled: true,
    },
  },
  {
    id: 'native-organ:Pipe1',
    name: 'Cathedral Pipe Organ',
    fileName: 'Cathedral Pipe Organ',
    relPath: 'OUTROS INSTRUMENTOS/Organ/Cathedral Pipe Organ',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'Pipe 1',
      drawbars: [8, 4, 8, 6, 5, 6, 4, 5, 6],
      percussion: 'Off',
      vibratoOn: false,
      rotaryEnabled: false,
    },
  },
  {
    id: 'native-organ:B3Bass',
    name: 'B3 Pedal Bass',
    fileName: 'B3 Pedal Bass',
    relPath: 'OUTROS INSTRUMENTOS/Organ/B3 Pedal Bass',
    format: 'organ-native',
    category: 'OUTROS INSTRUMENTOS',
    subcategory: 'Organ',
    subcategoryId: 'OUTROS INSTRUMENTOS/Organ',
    sectionEngine: 'organ',
    size: 0,
    source: 'native-organ',
    organPreset: {
      model: 'B3 Bass',
      drawbars: [8, 8, 0, 0, 0, 0, 0, 0, 0],
      percussion: 'Off',
      vibratoOn: false,
      rotaryEnabled: false,
    },
  },
];

const SUPPORTED_EXT_FORMAT: Record<string, InternalLibraryEntry['format']> = {
  '.npno': 'npno',
  '.nsmp': 'nsmp',
  '.nsmp3': 'nsmp3',
  '.nsmp4': 'nsmp4',
  '.ns4p': 'ns4p',
  '.ns4': 'ns4p',
  '.sf2': 'sf2',
  '.sf3': 'sf3',
  '.sfz': 'sfz',
  '.wav': 'wav',
  '.ogg': 'ogg',
  '.flac': 'flac',
  '.mp3': 'mp3',
  '.aif': 'aif',
  '.aiff': 'aif',
};

export const LIBRARY_FOLDER_STORAGE_KEY = 'en_stage_iv_internal_library_path';
const IDB_NAME = 'en_stage_internal_library_db';
const IDB_STORE = 'handles';
const IDB_DIR_KEY = 'library_dir_handle';

interface ElectronLibraryApi {
  getDefaultFolder: () => Promise<string | null>;
  pickFolder: () => Promise<string | null>;
  scanFolder: (
    folderPath: string
  ) => Promise<{
    folderPath: string | null;
    entries: Array<{ relPath: string; fileName: string; size: number; ext: string }>;
  }>;
  readFile: (folderPath: string, relPath: string) => Promise<ArrayBuffer>;
}

function getElectronLibraryApi(): ElectronLibraryApi | null {
  if (typeof window === 'undefined') return null;
  const api = (window as Window & { electronAPI?: { library?: ElectronLibraryApi } }).electronAPI
    ?.library;
  return api ?? null;
}

export function cleanInstrumentDisplayName(fileName: string): string {
  return fileName
    .replace(/\.(npno|nsmp4|nsmp3|nsmp|ns4p|ns4|sf2|sf3|sfz|wav|ogg|flac|mp3|aif|aiff)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+(Sml|Med|Lrg|XL|V\d+(\.\d+)?)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function classifyLibraryEntry(
  relPath: string,
  fileName: string
): { category: LibraryCategoryId; subcategory: string; subcategoryId: string; sectionEngine: LibrarySectionEngine } {
  const norm = `${relPath} ${fileName}`.toLowerCase().replace(/[_\\/-]+/g, ' ');
  const extMatch = /\.([a-z0-9]+)$/i.exec(fileName);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '';

  if (ext === '.ns4p' || ext === '.ns4') {
    if (/grand|royal|imperial|white|velvet|silver|studio grand|italian|lady d/i.test(norm)) {
      return { category: 'PIANO', subcategory: 'Grand', subcategoryId: 'PIANO/Grand', sectionEngine: 'program' };
    }
    if (/upright|amber|rain|bambino|black up|mellow/i.test(norm)) {
      return { category: 'PIANO', subcategory: 'Upright', subcategoryId: 'PIANO/Upright', sectionEngine: 'program' };
    }
    if (/rhodes|wurli|ep\d|suitcase|sparkle|nefertiti|mk\s?[125]/i.test(norm)) {
      return { category: 'PIANO', subcategory: 'Electric', subcategoryId: 'PIANO/Electric', sectionEngine: 'program' };
    }
    if (/organ|b3|hammond|vox|farfisa|pipe/i.test(norm)) {
      return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Organ', subcategoryId: 'OUTROS INSTRUMENTOS/Organ', sectionEngine: 'program' };
    }
    if (/pad|atmos|warm/i.test(norm)) {
      return { category: 'SYNTH', subcategory: 'Pads', subcategoryId: 'SYNTH/Pads', sectionEngine: 'program' };
    }
    if (/string/i.test(norm)) {
      return { category: 'SYNTH', subcategory: 'Strings', subcategoryId: 'SYNTH/Strings', sectionEngine: 'program' };
    }
    if (/lead/i.test(norm)) {
      return { category: 'SYNTH', subcategory: 'Leads', subcategoryId: 'SYNTH/Leads', sectionEngine: 'program' };
    }
    if (/pluck|arp/i.test(norm)) {
      return { category: 'SYNTH', subcategory: 'Plucks', subcategoryId: 'SYNTH/Plucks', sectionEngine: 'program' };
    }
    if (/bass/i.test(norm)) {
      return { category: 'SYNTH', subcategory: 'Basses', subcategoryId: 'SYNTH/Basses', sectionEngine: 'program' };
    }
    return { category: 'PIANO', subcategory: 'Grand', subcategoryId: 'PIANO/Grand', sectionEngine: 'program' };
  }

  // Exact folder matches first (e.g. "PIANO/Grand/White Grand.npno")
  const normPath = relPath.toLowerCase().replace(/\\/g, '/');
  for (const cat of LIBRARY_CATEGORY_TREE) {
    for (const sub of cat.subcategories) {
      const subKey = sub.label.toLowerCase();
      if (normPath.includes(`/${subKey}/`) || normPath.startsWith(`${subKey}/`)) {
        return {
          category: cat.id,
          subcategory: sub.label,
          subcategoryId: sub.id,
          sectionEngine: sub.sectionEngine,
        };
      }
    }
  }

  // PIANO category detection (or any .npno file!)
  if (/clavinet|clav\b|d6\b/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Clavinet', subcategoryId: 'PIANO/Clavinet', sectionEngine: 'piano' };
  }
  if (/digital|dx7|cp80|cp70|mks|tx816|fm piano/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Digital', subcategoryId: 'PIANO/Digital', sectionEngine: 'piano' };
  }
  if (/rhodes|wurli|wurlitzer|200a|suitcase|sparkle|nefertiti|ep[1-9]\b|electric piano/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Electric', subcategoryId: 'PIANO/Electric', sectionEngine: 'piano' };
  }
  if (/upright|amber|rain piano|bambino|black upright|grand upright|pearl upright|queen upright/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Upright', subcategoryId: 'PIANO/Upright', sectionEngine: 'piano' };
  }
  if (/harpsichord|celesta|piano misc|toy piano|prepared/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Misc', subcategoryId: 'PIANO/Misc', sectionEngine: 'piano' };
  }
  if (ext === '.npno' || /grand|imperial|white grand|royal|silver|velvet|italian|lady d|stockholm|studio grand|bright grand/i.test(norm)) {
    return { category: 'PIANO', subcategory: 'Grand', subcategoryId: 'PIANO/Grand', sectionEngine: 'piano' };
  }

  // SYNTH categories
  if (/\bsynth\b|\bpad\b|pads|ambient|atmos|shimmer|sweep|drone/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Pads', subcategoryId: 'SYNTH/Pads', sectionEngine: 'synth' };
  }
  if (/\blead\b|leads|mono lead|sync lead|solo synth/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Leads', subcategoryId: 'SYNTH/Leads', sectionEngine: 'synth' };
  }
  if (/\bpluck\b|plucks|arp\b|bell|kalimba|marimba/i.test(norm) && /synth/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Plucks', subcategoryId: 'SYNTH/Plucks', sectionEngine: 'synth' };
  }
  if (/synth bass|sub bass|moog|minimoog|acid|analog bass|808/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Basses', subcategoryId: 'SYNTH/Basses', sectionEngine: 'synth' };
  }
  if (/synth string|string synth|juno string|solina/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Strings', subcategoryId: 'SYNTH/Strings', sectionEngine: 'synth' };
  }

  // OUTROS INSTRUMENTOS
  if (/accordion|harmonica|harmonium|bandoneon|concertina/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Accordion Harm', subcategoryId: 'OUTROS INSTRUMENTOS/Accordion Harm', sectionEngine: 'synth' };
  }
  if (/mellotron|chamberlin|tron\b/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Mellotron', subcategoryId: 'OUTROS INSTRUMENTOS/Mellotron', sectionEngine: 'synth' };
  }
  if (/choir|vocal|voice|vox hum|aah|ooh|gospel choir/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Choir', subcategoryId: 'OUTROS INSTRUMENTOS/Choir', sectionEngine: 'synth' };
  }
  if (/brass.*solo|trumpet|trombone|french horn|flugel|sax\b/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Brass Solo', subcategoryId: 'OUTROS INSTRUMENTOS/Brass Solo', sectionEngine: 'synth' };
  }
  if (/brass|horn section|big band/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Brass Ensemble', subcategoryId: 'OUTROS INSTRUMENTOS/Brass Ensemble', sectionEngine: 'synth' };
  }
  if (/guitar|plucked|harp|banjo|ukulele|mandolin|nylon|steel|strat|tele|sitar/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Guitar Plucked', subcategoryId: 'OUTROS INSTRUMENTOS/Guitar Plucked', sectionEngine: 'synth' };
  }
  if (/percussion|tuned|marimba|vibraphone|vibes|xylophone|glock|timpani|bell|celesta|kalimba|steel drum/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Percussion Tuned', subcategoryId: 'OUTROS INSTRUMENTOS/Percussion Tuned', sectionEngine: 'synth' };
  }
  if (/organ|hammond|b3\b|farfisa|vox cont|pipe organ|church organ/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Organ', subcategoryId: 'OUTROS INSTRUMENTOS/Organ', sectionEngine: 'organ' };
  }
  if (/analog string|strings analog|string mach|oberheim/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Strings Analog', subcategoryId: 'OUTROS INSTRUMENTOS/Strings Analog', sectionEngine: 'synth' };
  }
  if (/violin|viola|cello|solo string|strings solo/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Strings Solo', subcategoryId: 'OUTROS INSTRUMENTOS/Strings Solo', sectionEngine: 'synth' };
  }
  if (/string|cinematic|ensemble|chamber|pizzicato|tremolo/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Strings Ensemble', subcategoryId: 'OUTROS INSTRUMENTOS/Strings Ensemble', sectionEngine: 'synth' };
  }
  if (/flute|clarinet|oboe|bassoon|recorder|wind solo/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Wind Solo', subcategoryId: 'OUTROS INSTRUMENTOS/Wind Solo', sectionEngine: 'synth' };
  }
  if (/wind|woodwind|pipes/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Wind Ensemble', subcategoryId: 'OUTROS INSTRUMENTOS/Wind Ensemble', sectionEngine: 'synth' };
  }
  if (/orchestr|symphon/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Orchestral', subcategoryId: 'OUTROS INSTRUMENTOS/Orchestral', sectionEngine: 'synth' };
  }
  if (/bass|upright bass|fretless|slap|precision|jazz bass/i.test(norm)) {
    return { category: 'OUTROS INSTRUMENTOS', subcategory: 'Bass', subcategoryId: 'OUTROS INSTRUMENTOS/Bass', sectionEngine: 'synth' };
  }
  if (/pluck/i.test(norm)) {
    return { category: 'SYNTH', subcategory: 'Plucks', subcategoryId: 'SYNTH/Plucks', sectionEngine: 'synth' };
  }

  return { category: 'SYNTH', subcategory: 'Pads', subcategoryId: 'SYNTH/Pads', sectionEngine: 'synth' };
}

function makeEntryFromMeta(
  relPath: string,
  fileName: string,
  size: number,
  source: InternalLibraryEntry['source'],
  extra: Partial<InternalLibraryEntry>
): InternalLibraryEntry | null {
  const extMatch = /\.([a-z0-9]+)$/i.exec(fileName);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '';
  const format = SUPPORTED_EXT_FORMAT[ext];
  if (!format) return null;
  const cls = classifyLibraryEntry(relPath, fileName);
  const cleanName = cleanInstrumentDisplayName(fileName) || fileName;
  return {
    id: `${source}:${relPath}`,
    name: cleanName,
    fileName,
    relPath,
    format,
    category: cls.category,
    subcategory: cls.subcategory,
    subcategoryId: cls.subcategoryId,
    sectionEngine: cls.sectionEngine,
    size,
    source,
    ...extra,
  };
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveDirHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(handle, IDB_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function loadSavedDirHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openHandleDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_DIR_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function walkWebDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
  prefix = '',
  out: InternalLibraryEntry[] = []
): Promise<InternalLibraryEntry[]> {
  if (out.length >= 10000) return out;
  const iterable = dirHandle as FileSystemDirectoryHandle & {
    entries: () => AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  for await (const [name, handle] of iterable.entries()) {
    if (out.length >= 10000) break;
    if (name.startsWith('.') || name === '__MACOSX') continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      await walkWebDirectoryHandle(handle as FileSystemDirectoryHandle, relPath, out);
    } else if (handle.kind === 'file') {
      const fileHandle = handle as FileSystemFileHandle;
      const entry = makeEntryFromMeta(relPath, name, 0, 'web-handle', { fileHandle });
      if (entry) out.push(entry);
    }
  }
  return out;
}

export async function discoverBundledLibraryEntries(): Promise<InternalLibraryEntry[]> {
  try {
    const basePrefix =
      typeof window !== 'undefined' && window.location.protocol === 'file:'
        ? './library'
        : '/library';
    const res = await fetch(`${basePrefix}/manifest.json`, { cache: 'no-cache' });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      entries?: Array<{
        path?: string;
        name?: string;
        category?: LibraryCategoryId;
        subcategory?: string;
        size?: number;
      }>;
    };
    const out: InternalLibraryEntry[] = [];
    for (const item of json.entries ?? []) {
      if (!item.path) continue;
      const cleanPath = item.path.replace(/^\/+/, '');
      const fileName = cleanPath.split('/').pop() ?? cleanPath;
      const entry = makeEntryFromMeta(cleanPath, fileName, item.size ?? 0, 'bundled', {
        url: `${basePrefix}/${cleanPath.split('/').map(encodeURIComponent).join('/')}`,
      });
      if (!entry) continue;
      if (item.name) entry.name = item.name;
      if (item.category && item.subcategory) {
        entry.category = item.category;
        entry.subcategory = item.subcategory;
        entry.subcategoryId = `${item.category}/${item.subcategory}`;
        if (entry.format !== 'ns4p') {
          entry.sectionEngine =
            item.category === 'PIANO'
              ? 'piano'
              : item.subcategory === 'Organ'
                ? 'organ'
                : 'synth';
        }
      }
      out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

function mergeLibraryEntriesByPath(
  primary: InternalLibraryEntry[],
  secondary: InternalLibraryEntry[]
): InternalLibraryEntry[] {
  const seen = new Set<string>();
  const out: InternalLibraryEntry[] = [];
  for (const e of [...primary, ...secondary]) {
    const key = e.relPath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

export async function discoverAutoLibrary(): Promise<{
  folderLabel: string | null;
  entries: InternalLibraryEntry[];
}> {
  const bundled = await discoverBundledLibraryEntries();
  const electronApi = getElectronLibraryApi();

  if (electronApi) {
    let savedPath: string | null = null;
    try {
      savedPath = localStorage.getItem(LIBRARY_FOLDER_STORAGE_KEY);
    } catch {
      savedPath = null;
    }
    const targetFolder = savedPath || (await electronApi.getDefaultFolder());
    if (targetFolder) {
      const scan = await electronApi.scanFolder(targetFolder);
      if (scan.folderPath) {
        const fsEntries: InternalLibraryEntry[] = [];
        for (const item of scan.entries) {
          const entry = makeEntryFromMeta(item.relPath, item.fileName, item.size, 'electron-fs', {
            folderPath: scan.folderPath,
          });
          if (entry) fsEntries.push(entry);
        }
        return {
          folderLabel: scan.folderPath.split(/[\\/]/).filter(Boolean).pop() ?? scan.folderPath,
          entries: mergeLibraryEntriesByPath(fsEntries, bundled),
        };
      }
    }
    return { folderLabel: bundled.length > 0 ? 'public/library' : null, entries: bundled };
  }

  // Web browser persisted handle (if previously linked and permission still granted)
  try {
    const handle = await loadSavedDirHandle();
    if (handle) {
      const permApi = handle as FileSystemDirectoryHandle & {
        queryPermission?: (opts: { mode: 'read' }) => Promise<PermissionState>;
      };
      const state = permApi.queryPermission
        ? await permApi.queryPermission({ mode: 'read' })
        : 'granted';
      if (state === 'granted') {
        const webEntries = await walkWebDirectoryHandle(handle);
        return {
          folderLabel: handle.name,
          entries: [...bundled, ...webEntries],
        };
      }
    }
  } catch {
    // Ignore permission errors on auto-restore
  }

  return { folderLabel: bundled.length > 0 ? 'Biblioteca Interna' : null, entries: bundled };
}

export async function linkInternalLibraryFolder(): Promise<{
  folderLabel: string | null;
  entries: InternalLibraryEntry[];
} | null> {
  const electronApi = getElectronLibraryApi();
  if (electronApi) {
    const picked = await electronApi.pickFolder();
    if (!picked) return null;
    try {
      localStorage.setItem(LIBRARY_FOLDER_STORAGE_KEY, picked);
    } catch {
      // ignore storage errors
    }
    const scan = await electronApi.scanFolder(picked);
    const bundled = await discoverBundledLibraryEntries();
    const fsEntries: InternalLibraryEntry[] = [];
    for (const item of scan.entries) {
      const entry = makeEntryFromMeta(item.relPath, item.fileName, item.size, 'electron-fs', {
        folderPath: scan.folderPath ?? picked,
      });
      if (entry) fsEntries.push(entry);
    }
    return {
      folderLabel: (scan.folderPath ?? picked).split(/[\\/]/).filter(Boolean).pop() ?? picked,
      entries: [...bundled, ...fsEntries],
    };
  }

  const win = window as Window & {
    showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
  };
  if (typeof win.showDirectoryPicker === 'function') {
    try {
      const handle = await win.showDirectoryPicker({ mode: 'read' });
      await saveDirHandle(handle);
      const bundled = await discoverBundledLibraryEntries();
      const webEntries = await walkWebDirectoryHandle(handle);
      return {
        folderLabel: handle.name,
        entries: [...bundled, ...webEntries],
      };
    } catch {
      return null;
    }
  }

  return null;
}

export async function indexFilesFromWebInput(
  fileList: FileList | File[]
): Promise<{ folderLabel: string; entries: InternalLibraryEntry[] }> {
  const files = Array.from(fileList);
  const firstRel = (files[0] as File & { webkitRelativePath?: string } | undefined)?.webkitRelativePath;
  const folderLabel = firstRel && firstRel.includes('/') ? firstRel.split('/')[0] : 'Pasta Vinculada';
  const bundled = await discoverBundledLibraryEntries();
  const out: InternalLibraryEntry[] = [];
  for (const file of files) {
    const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const entry = makeEntryFromMeta(relPath, file.name, file.size, 'web-files', { file });
    if (entry) out.push(entry);
  }
  return { folderLabel, entries: [...bundled, ...out] };
}

export async function readInternalLibraryEntryFile(entry: InternalLibraryEntry): Promise<File> {
  if (entry.source === 'web-files' && entry.file) {
    return entry.file;
  }
  if (entry.source === 'web-handle' && entry.fileHandle) {
    return entry.fileHandle.getFile();
  }
  if (entry.source === 'electron-fs' && entry.folderPath) {
    const api = getElectronLibraryApi();
    if (!api) throw new Error('IPC da biblioteca indisponível.');
    const ab = await api.readFile(entry.folderPath, entry.relPath);
    return new File([ab], entry.fileName);
  }
  if (entry.source === 'bundled' && entry.url) {
    const res = await fetch(entry.url);
    if (!res.ok) throw new Error(`Falha ao carregar "${entry.fileName}" (${res.status}).`);
    const ab = await res.arrayBuffer();
    return new File([ab], entry.fileName);
  }
  throw new Error(`Fonte inválida para "${entry.fileName}".`);
}

export function matchLibraryEntriesForNs4p(
  refs: string[],
  entries: InternalLibraryEntry[]
): { pianoEntry: InternalLibraryEntry | null; synthEntry: InternalLibraryEntry | null } {
  const playableSamples = entries.filter(
    (e) =>
      e.source !== 'native-organ' &&
      e.format !== 'ns4p' &&
      (e.format === 'npno' ||
        e.format === 'nsmp' ||
        e.format === 'nsmp3' ||
        e.format === 'nsmp4' ||
        e.format === 'sf2' ||
        e.format === 'sf3' ||
        e.format === 'sfz' ||
        e.format === 'wav')
  );
  if (playableSamples.length === 0 || refs.length === 0) {
    return { pianoEntry: null, synthEntry: null };
  }

  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const scoreEntry = (entry: InternalLibraryEntry, refTokens: string[]) => {
    const target = normalize(`${entry.name} ${entry.fileName}`);
    let best = 0;
    for (const ref of refTokens) {
      if (!ref || ref.length < 3) continue;
      if (target === ref) best = Math.max(best, 100);
      else if (target.includes(ref)) best = Math.max(best, 60 + Math.min(25, ref.length));
      else {
        const words = ref.split(' ').filter((w) => w.length >= 3);
        const hits = words.filter((w) => target.includes(w)).length;
        if (hits > 0) best = Math.max(best, hits * 18);
      }
    }
    return best;
  };

  const normRefs = refs.map(normalize).filter((r) => r.length >= 3);
  let bestPiano: { entry: InternalLibraryEntry; score: number } | null = null;
  let bestSynth: { entry: InternalLibraryEntry; score: number } | null = null;

  for (const e of playableSamples) {
    const sc = scoreEntry(e, normRefs);
    if (sc < 36) continue;
    if (e.category === 'PIANO' || e.format === 'npno') {
      if (!bestPiano || sc > bestPiano.score) bestPiano = { entry: e, score: sc };
    } else {
      if (!bestSynth || sc > bestSynth.score) bestSynth = { entry: e, score: sc };
    }
  }

  return {
    pianoEntry: bestPiano?.entry ?? null,
    synthEntry: bestSynth?.entry ?? null,
  };
}

export function getSectionSlots(section: 'piano' | 'organ' | 'synth'): [LayerId, LayerId] {
  if (section === 'piano') return ['pianoA', 'pianoB'];
  if (section === 'organ') return ['organA', 'organB'];
  return ['synthA', 'synthB'];
}

export function formatLibraryBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
