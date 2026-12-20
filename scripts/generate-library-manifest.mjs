import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const LIBRARY_ROOT = path.join(ROOT_DIR, 'public', 'library');
const MANIFEST_PATH = path.join(LIBRARY_ROOT, 'manifest.json');

export const LIBRARY_FOLDERS = {
  PIANO: ['Clavinet', 'Digital', 'Electric', 'Grand', 'Misc', 'Upright'],
  'OUTROS INSTRUMENTOS': [
    'Accordion Harm',
    'Bass',
    'Brass Ensemble',
    'Brass Solo',
    'Choir',
    'Guitar Plucked',
    'Mellotron',
    'Orchestral',
    'Organ',
    'Percussion Tuned',
    'Strings Analog',
    'Strings Ensemble',
    'Strings Solo',
    'Wind Ensemble',
    'Wind Solo',
  ],
  SYNTH: ['Strings', 'Pads', 'Leads', 'Plucks', 'Basses'],
};

const SUPPORTED_EXTS = new Set([
  '.npno',
  '.nsmp',
  '.nsmp3',
  '.nsmp4',
  '.ns4p',
  '.ns4',
  '.sf2',
  '.sf3',
  '.sfz',
  '.wav',
  '.ogg',
  '.flac',
  '.mp3',
  '.aif',
  '.aiff',
]);

function cleanDisplayName(fileName) {
  return fileName
    .replace(/\.(npno|nsmp4|nsmp3|nsmp|ns4p|ns4|sf2|sf3|sfz|wav|ogg|flac|mp3|aif|aiff)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+(Sml|Med|Lrg|XL|V\d+(\.\d+)?)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function ensureLibraryFolders(libraryRoot = LIBRARY_ROOT) {
  fs.mkdirSync(libraryRoot, { recursive: true });
  for (const [category, subcategories] of Object.entries(LIBRARY_FOLDERS)) {
    for (const subcategory of subcategories) {
      const dirPath = path.join(libraryRoot, category, subcategory);
      fs.mkdirSync(dirPath, { recursive: true });
      const gitkeepPath = path.join(dirPath, '.gitkeep');
      if (!fs.existsSync(gitkeepPath)) {
        fs.writeFileSync(gitkeepPath, '', 'utf8');
      }
    }
  }
}

function resolveCategoryFromRelPath(relPath) {
  const parts = relPath.split('/');
  if (parts.length >= 3) {
    const cat = parts[0];
    const sub = parts[1];
    if (LIBRARY_FOLDERS[cat] && LIBRARY_FOLDERS[cat].includes(sub)) {
      return { category: cat, subcategory: sub };
    }
  }
  const lower = relPath.toLowerCase();
  for (const [cat, subs] of Object.entries(LIBRARY_FOLDERS)) {
    for (const sub of subs) {
      const subLower = sub.toLowerCase();
      if (lower.startsWith(`${subLower}/`) || lower.includes(`/${subLower}/`)) {
        return { category: cat, subcategory: sub };
      }
    }
  }
  return {};
}

function scanLibraryFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const dirents = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of dirents) {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanLibraryFiles(fullPath, rootDir, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_EXTS.has(ext)) continue;
      const stat = fs.statSync(fullPath);
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      const { category, subcategory } = resolveCategoryFromRelPath(relPath);
      const item = {
        path: relPath,
        name: cleanDisplayName(entry.name) || entry.name,
        size: stat.size,
      };
      if (category && subcategory) {
        item.category = category;
        item.subcategory = subcategory;
      }
      out.push(item);
    }
  }
  return out;
}

export function generateLibraryManifest(libraryRoot = LIBRARY_ROOT, manifestPath = MANIFEST_PATH) {
  ensureLibraryFolders(libraryRoot);
  const entries = scanLibraryFiles(libraryRoot, libraryRoot).sort((a, b) =>
    a.path.localeCompare(b.path, 'pt-BR', { sensitivity: 'base' })
  );
  const payload = {
    version: 1,
    description:
      'Pasta automática da Biblioteca Interna do EN Stage IV. Coloque arquivos .npno, .nsmp, .nsmp3, .nsmp4, .ns4p, .sf2, .sf3, .sfz ou .wav/.ogg/.flac dentro das subpastas correspondentes (PIANO/Grand, PIANO/Digital, PIANO/Upright, SYNTH/Pads, etc.). Este manifest é gerado automaticamente.',
    entries,
  };
  const nextJson = `${JSON.stringify(payload, null, 2)}\n`;
  const prevJson = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
  if (prevJson !== nextJson) {
    fs.writeFileSync(manifestPath, nextJson, 'utf8');
  }
  return entries.length;
}

// Allow running directly via `node scripts/generate-library-manifest.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const count = generateLibraryManifest();
  console.log(`[library] Pastas verificadas e manifest atualizado (${count} arquivos encontrados).`);
}
