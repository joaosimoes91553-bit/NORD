#!/usr/bin/env bash
set -euo pipefail

echo "=== Nord Stage 4 - Build Executavel macOS (.dmg / .zip) com CoreMIDI Nativo ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/"
  exit 1
fi

ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then
  TARGET_ARCH="--arm64"
else
  TARGET_ARCH="--x64"
fi

echo "[1/4] Instalando dependencias do projeto..."
npm install --legacy-peer-deps

echo "[2/4] Compilando a interface (Vite)..."
npm run build

echo "[3/4] Instalando Electron Builder e CoreMIDI nativo (@julusian/midi)..."
npm install --no-save --legacy-peer-deps electron electron-builder @julusian/midi

echo "[4/4] Gerando app macOS (.dmg e .zip) para ${ARCH}..."
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.json --mac "$TARGET_ARCH" --publish never

echo ""
echo "[OK] Arquivos macOS com CoreMIDI Nativo gerados na pasta 'release/'."
if command -v open >/dev/null 2>&1 && [ -d release ]; then
  open release
fi
