#!/usr/bin/env bash
set -euo pipefail

echo "=== EN Stage IV - Build Universal macOS (.dmg / .zip) com CoreMIDI Nativo ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/"
  exit 1
fi

echo "[1/4] Instalando dependencias do projeto..."
npm install --legacy-peer-deps

echo "[2/4] Indexando Factory Library e compilando a interface (Vite)..."
npm run library:index
npm run build

echo "[3/4] Instalando Electron 37, Builder e CoreMIDI nativo (@julusian/midi)..."
npm_config_build_from_source=false npm install --no-save --legacy-peer-deps electron@^37.6.0 electron-builder@^26.0.12 @julusian/midi

PREBUILDS="node_modules/@julusian/midi/prebuilds"
if [ -d "$PREBUILDS" ]; then
  find "$PREBUILDS" -maxdepth 1 -mindepth 1 ! -name 'darwin-*' -exec rm -rf {} + || true
  if [ -d "$PREBUILDS/darwin-x64" ] && [ -d "$PREBUILDS/darwin-arm64" ]; then
    for x64node in "$PREBUILDS/darwin-x64"/*.node; do
      [ -f "$x64node" ] || continue
      base="$(basename "$x64node")"
      armnode="$PREBUILDS/darwin-arm64/$base"
      [ -f "$armnode" ] || continue

      x64_archs="$(lipo -archs "$x64node" 2>/dev/null || echo "")"
      arm_archs="$(lipo -archs "$armnode" 2>/dev/null || echo "")"
      if echo "$x64_archs" | grep -qw "x86_64" && echo "$x64_archs" | grep -qw "arm64"; then
        cp "$x64node" "$armnode"
      elif echo "$arm_archs" | grep -qw "x86_64" && echo "$arm_archs" | grep -qw "arm64"; then
        cp "$armnode" "$x64node"
      elif [ "$x64_archs" != "$arm_archs" ] && [ -n "$x64_archs" ] && [ -n "$arm_archs" ]; then
        lipo -create "$x64node" "$armnode" -output "/tmp/$base.universal"
        cp "/tmp/$base.universal" "$x64node"
        cp "/tmp/$base.universal" "$armnode"
        rm -f "/tmp/$base.universal"
      fi
    done
  fi
  if ls "$PREBUILDS"/darwin-*/*.node >/dev/null 2>&1; then
    rm -rf node_modules/@julusian/midi/build
  fi
fi

# Remove build-time native bindings (@rolldown, fsevents) after Vite build finishes
rm -rf node_modules/@rolldown node_modules/fsevents

echo "[4/4] Gerando app macOS Universal (Intel + Apple Silicon)..."
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --config electron-builder.json --mac --universal --publish never

echo ""
echo "[OK] Instalador Universal macOS (Intel + Apple Silicon) gerado na pasta 'release/'."
if command -v open >/dev/null 2>&1 && [ -d release ]; then
  open release
fi
