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
    .replace(/_(\d+)_(\d+)$/, ' $1.$2') // versão no fim: "..._6_2" -> "... 6.2"
    .replace(/[_]+/g, ' ')
    .replace(/\s+(Sml|Med|Lrg|XL|V\d+(\.\d+)?)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Avisos do último índice (arquivos .npno inválidos que foram ignorados).
export const factoryWarnings = [];

const NPNO_HEADER_BYTES = 0x800;

function readAscii(buf, start, end) {
  let out = '';
  for (let i = start; i < end && i < buf.length; i++) {
    if (buf[i] === 0) break;
    out += String.fromCharCode(buf[i]);
  }
  return out.trim();
}

// Valida o cabeçalho CBIN/CNSP de um .npno (mesmas regras do nordNpnoDecoder.ts)
// e devolve os metadados. Pega arquivo corrompido, página HTML baixada no lugar
// do arquivo, etc., antes de empacotar no instalador.
export function readNpnoHeader(fullPath) {
  let fd = null;
  try {
    fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(NPNO_HEADER_BYTES);
    const n = fs.readSync(fd, buf, 0, NPNO_HEADER_BYTES, 0);
    if (n < NPNO_HEADER_BYTES) return { valid: false, reason: 'arquivo truncado' };
    if (readAscii(buf, 0, 4) !== 'CBIN') return { valid: false, reason: 'assinatura CBIN ausente' };
    if (readAscii(buf, 8, 12) !== 'npno') return { valid: false, reason: 'não é um container npno' };
    const generation = buf.readUInt32LE(4);
    if (generation !== 0 && generation !== 1) {
      return { valid: false, reason: `geração CBIN ${generation} não suportada` };
    }
    const body = generation === 0 ? 0x18 : 0x2c;
    if (readAscii(buf, body, body + 4) !== 'CNSP') return { valid: false, reason: 'assinatura CNSP ausente' };
    const streamVersion = buf.readUInt16BE(body + 0x04);
    if (streamVersion < 0x300 || streamVersion > 0x4ff) {
      return { valid: false, reason: `versão CNSP 0x${streamVersion.toString(16)} não suportada` };
    }
    const channels = buf.readUInt16BE(body + 0x61e);
    if (channels !== 1 && channels !== 2) return { valid: false, reason: `canais inválidos (${channels})` };
    const strokes = buf.readUInt16BE(body + 0x620);
    const combined = readAscii(buf, body + 0x1c, body + 0x3c); // "Amber Upright#GrSt 132  XL"
    const hash = combined.indexOf('#');
    const title = (hash >= 0 ? combined.slice(0, hash) : combined).trim();
    const model = (hash >= 0 ? combined.slice(hash + 1) : '').replace(/\s+/g, ' ').trim();
    return { valid: true, title, model, strokes, channels };
  } catch (err) {
    return { valid: false, reason: String(err && err.message ? err.message : err) };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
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
      if (stat.size <= 0) continue;
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      const { category, subcategory } = resolveCategoryFromRelPath(relPath);
      const item = {
        path: relPath,
        name: cleanDisplayName(entry.name) || entry.name,
        size: stat.size,
      };
      if (ext === '.npno') {
        const hdr = readNpnoHeader(fullPath);
        if (!hdr.valid) {
          factoryWarnings.push(`${relPath}: ${hdr.reason}`);
          console.warn(`[factory-library] ignorado (${hdr.reason}): ${relPath}`);
          continue;
        }
        if (hdr.title) item.title = hdr.title;
        if (hdr.model) item.model = hdr.model;
        item.strokes = hdr.strokes;
      }
      if (category && subcategory) {
        item.category = category;
        item.subcategory = subcategory;
      }
      out.push(item);
    }
  }
  return out;
}

function syncOptionalFactorySource(libraryRoot) {
  const candidates = [
    process.env.FACTORY_LIBRARY_DIR,
    path.join(ROOT_DIR, 'factory-content'),
  ].filter(Boolean);

  for (const srcRoot of candidates) {
    if (!fs.existsSync(srcRoot) || !fs.statSync(srcRoot).isDirectory()) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SUPPORTED_EXTS.has(ext)) continue;
          const st = fs.statSync(full);
          if (st.size <= 0) continue;
          const rel = path.relative(srcRoot, full).split(path.sep).join('/');
          if (ext === '.npno') {
            const hdr = readNpnoHeader(full);
            if (!hdr.valid) {
              factoryWarnings.push(`${rel}: ${hdr.reason}`);
              console.warn(`[factory-library] ignorado (${hdr.reason}): ${rel}`);
              continue;
            }
          }
          const dest = path.join(libraryRoot, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const sameSize = fs.existsSync(dest) && fs.statSync(dest).size === st.size;
          if (!sameSize) {
            fs.copyFileSync(full, dest);
          }
        }
      }
    };
    walk(srcRoot);
  }
}

export function generateLibraryManifest(libraryRoot = LIBRARY_ROOT, manifestPath = MANIFEST_PATH) {
  factoryWarnings.length = 0;
  ensureLibraryFolders(libraryRoot);
  if (path.resolve(libraryRoot) === path.resolve(LIBRARY_ROOT)) {
    syncOptionalFactorySource(libraryRoot);
  }

  const entries = scanLibraryFiles(libraryRoot, libraryRoot).sort((a, b) =>
    a.path.localeCompare(b.path, 'pt-BR', { sensitivity: 'base' })
  );
  const totalBytes = entries.reduce((acc, e) => acc + (e.size || 0), 0);

  const payload = {
    version: 1,
    factoryContent: true,
    totalBytes,
    description:
      'Pasta automática da Factory Content / Biblioteca Interna do EN Stage IV. Todos os arquivos colocados aqui (.npno, .nsmp, .nsmp3, .nsmp4, .ns4p, .sf2, .sf3, .sfz, .wav) são incorporados ao pacote do aplicativo e carregados automaticamente.',
    entries,
  };
  const nextJson = `${JSON.stringify(payload, null, 2)}\n`;
  const prevJson = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
  if (prevJson !== nextJson) {
    fs.writeFileSync(manifestPath, nextJson, 'utf8');
  }

  const factoryManifestPath = path.join(path.dirname(manifestPath), 'factory-manifest.json');
  const prevFactory = fs.existsSync(factoryManifestPath)
    ? fs.readFileSync(factoryManifestPath, 'utf8')
    : null;
  if (prevFactory !== nextJson) {
    fs.writeFileSync(factoryManifestPath, nextJson, 'utf8');
  }

  return entries.length;
}

// Allow running directly via `node scripts/generate-library-manifest.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const count = generateLibraryManifest();
  const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const mb = ((parsed.totalBytes || 0) / (1024 * 1024)).toFixed(1);
  console.log(`[factory-library] ${count} instrumento(s) indexado(s) (${mb} MB).`);
  if (factoryWarnings.length > 0 && process.env.FACTORY_STRICT === '1') {
    console.error(`[factory-library] ${factoryWarnings.length} arquivo(s) inválido(s):\n - ${factoryWarnings.join('\n - ')}`);
    process.exit(1);
  }
}
