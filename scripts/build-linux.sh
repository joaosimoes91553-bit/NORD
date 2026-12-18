#!/usr/bin/env bash
set -euo pipefail

echo "=== Nord Stage 4 - Build Linux (.AppImage e .deb) com ALSA MIDI Nativo ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/"
  exit 1
fi

echo "[1/4] Instalando dependencias do projeto..."
npm install --legacy-peer-deps

echo "[2/4] Compilando a interface (Vite)..."
npm run build

echo "[3/4] Instalando Electron 37, Builder e ALSA MIDI nativo (@julusian/midi)..."
npm install --no-save --legacy-peer-deps electron@^37.6.0 electron-builder@^26.0.12 @julusian/midi

PREBUILDS="node_modules/@julusian/midi/prebuilds"
if [ -d "$PREBUILDS" ]; then
  find "$PREBUILDS" -maxdepth 1 -mindepth 1 ! -name 'linux-*' -exec rm -rf {} + || true
fi

echo "[4/4] Gerando pacotes Linux (.AppImage e .deb)..."
npx electron-builder --config electron-builder.json --linux AppImage deb --x64 --publish never

echo ""
echo "[OK] Pacotes Linux (.AppImage e .deb) gerados na pasta 'release/'."
