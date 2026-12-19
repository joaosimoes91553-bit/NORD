'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Ad-hoc signs the packaged macOS Universal .app bundle so Apple Silicon (arm64)
 * and Intel (x64) Macs can launch it without "app cannot be opened" AMFI errors
 * when no Apple Developer ID certificate is configured.
 */
exports.default = async function macAdhocSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const outDirName = path.basename(context.appOutDir || '');
  if (
    outDirName.includes('-temp') ||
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

  const macOsBinDir = path.join(appPath, 'Contents', 'MacOS');
  if (fs.existsSync(macOsBinDir)) {
    for (const entry of fs.readdirSync(macOsBinDir)) {
      const binPath = path.join(macOsBinDir, entry);
      try {
        fs.chmodSync(binPath, 0o755);
      } catch {
        // Ignore chmod errors
      }
    }
  }

  try {
    execFileSync('xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    // xattr cleanup is best-effort
  }

  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath], {
    stdio: 'inherit',
  });
};
