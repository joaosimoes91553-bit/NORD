#!/usr/bin/env bash
set -euo pipefail

echo "=== Nord Stage 4 - Build Android APK (Celulares e Tablets 3GB+ RAM) ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/"
  exit 1
fi

echo "[1/5] Instalando dependencias do projeto..."
npm install --legacy-peer-deps

echo "[2/5] Compilando a interface (Vite)..."
npm run build

echo "[3/5] Removendo arquivos nao usados (mantendo paineis 2x nitidos e 1x lossless)..."
find dist/assets/aistudio -type f ! -name 'Nord_Stage_6_-_Name-Nord_Stage_6_de770c86.PNG' -delete 2>/dev/null || true
rm -rf dist/assets/prototype-6eea530
rm -f dist/assets/baked/panel_plate_2x.png

echo "[4/5] Instalando Capacitor Android e sincronizando projeto..."
npm install --no-save --legacy-peer-deps @capacitor/core@7 @capacitor/cli@7 @capacitor/android@7
if [ ! -d android ]; then
  npx cap add android
fi
npx cap sync android

MANIFEST="android/app/src/main/AndroidManifest.xml"
if [ -f "$MANIFEST" ]; then
  if ! grep -q 'android:largeHeap=' "$MANIFEST"; then
    sed -i.bak 's/<application/<application android:largeHeap="true"/' "$MANIFEST" && rm -f "${MANIFEST}.bak"
  fi
  if ! grep -q 'android:screenOrientation=' "$MANIFEST"; then
    sed -i.bak 's/<activity/<activity android:screenOrientation="sensorLandscape"/' "$MANIFEST" && rm -f "${MANIFEST}.bak"
  fi
  if ! grep -q 'MODIFY_AUDIO_SETTINGS' "$MANIFEST"; then
    sed -i.bak 's|</manifest>|    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />\n</manifest>|' "$MANIFEST" && rm -f "${MANIFEST}.bak"
  fi
fi

echo "[5/5] Gerando APK..."
(cd android && chmod +x gradlew && ./gradlew assembleDebug --no-daemon)
mkdir -p release
cp android/app/build/outputs/apk/debug/app-debug.apk release/NordStage4-Android.apk

echo ""
echo "[OK] APK gerado em: release/NordStage4-Android.apk"
