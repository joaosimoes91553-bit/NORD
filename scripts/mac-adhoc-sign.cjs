'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MACHO_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xfeedfacf, // MH_MAGIC_64
  0xcefaedfe, // MH_CIGAM
  0xcffaedfe, // MH_CIGAM_64
  0xcafebabe, // FAT_MAGIC (also Java class, excluded below by extension/location)
  0xbebafeca, // FAT_CIGAM
]);

function isMachOBinary(filePath) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 8) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    if (bytesRead < 8) return false;
    const magic = buf.readUInt32BE(0);
    if (!MACHO_MAGICS.has(magic)) return false;
    if (magic === 0xcafebabe) {
      const nfatArch = buf.readUInt32BE(4);
      return nfatArch >= 1 && nfatArch <= 10;
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

function collectTargets(rootDir) {
  const binaries = [];
  const bundles = [];

  function walk(dir, currentBundleDir = null) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (entry.name.endsWith('.framework') || entry.name.endsWith('.app')) {
          walk(fullPath, fullPath);
          bundles.push(fullPath);
        } else {
          walk(fullPath, currentBundleDir);
        }
      } else if (entry.isFile()) {
        // Skip the bundle's primary MacOS executable / framework main image;
        // signing the enclosing .app / .framework bundle signs its main executable.
        const relToBundle = currentBundleDir ? path.relative(currentBundleDir, fullPath) : '';
        const isTopBundleMacOsMain =
          currentBundleDir &&
          currentBundleDir.endsWith('.app') &&
          relToBundle.startsWith(`Contents${path.sep}MacOS${path.sep}`);
        const isFrameworkMain =
          currentBundleDir &&
          currentBundleDir.endsWith('.framework') &&
          relToBundle ===
            path.join('Versions', 'A', path.basename(currentBundleDir, '.framework'));

        if (isTopBundleMacOsMain || isFrameworkMain) continue;

        if (
          entry.name.endsWith('.node') ||
          entry.name.endsWith('.dylib') ||
          entry.name.endsWith('.so') ||
          isMachOBinary(fullPath)
        ) {
          binaries.push(fullPath);
        }
      }
    }
  }

  walk(rootDir, path.dirname(rootDir));
  return { binaries, bundles };
}

function chmodDirExecutables(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    try {
      fs.chmodSync(path.join(dirPath, entry.name), 0o755);
    } catch {
      // Ignore chmod errors
    }
  }
}

function signItem(targetPath) {
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', targetPath], {
    stdio: 'inherit',
  });
}

/**
 * Ad-hoc signs the packaged macOS Universal .app bundle inside-out during afterPack
 * so Apple Silicon (arm64) and Intel (x64) Macs have valid Mach-O & nested helper
 * signatures even when CSC_IDENTITY_AUTO_DISCOVERY=false / identity=null.
 */
exports.default = async function macAdhocSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const outDirName = path.basename(context.appOutDir || '');
  // Skip temporary per-arch slice directories produced prior to @electron/universal merge
  if (
    outDirName.includes('-temp') ||
    outDirName.includes('--x64') ||
    outDirName.includes('--arm64') ||
    outDirName.includes('universal-x64') ||
    outDirName.includes('universal-arm64')
  ) {
    return;
  }

  const productFilename = context.packager?.appInfo?.productFilename || 'EN Stage IV';
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  if (!fs.existsSync(appPath)) {
    return;
  }

  const contentsDir = path.join(appPath, 'Contents');
  const frameworksDir = path.join(contentsDir, 'Frameworks');

  chmodDirExecutables(path.join(contentsDir, 'MacOS'));
  if (fs.existsSync(frameworksDir)) {
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.app')) {
        chmodDirExecutables(path.join(frameworksDir, entry.name, 'Contents', 'MacOS'));
      }
    }
  }

  try {
    execFileSync('xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    // xattr cleanup is best-effort
  }

  // Inside-out ad-hoc signing: nested Mach-O binaries -> .framework/.app bundles (deepest first) -> main .app
  const { binaries, bundles } = collectTargets(contentsDir);

  for (const bin of binaries) {
    signItem(bin);
  }

  bundles.sort((a, b) => b.length - a.length);
  for (const bundle of bundles) {
    signItem(bundle);
  }

  signItem(appPath);

  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit',
  });
};
