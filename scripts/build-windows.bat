@echo off
setlocal
title Nord Stage 4 - Build Executavel Windows (.exe) com MIDI Nativo

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/
  pause
  exit /b 1
)

echo [1/4] Instalando dependencias do projeto...
call npm install --legacy-peer-deps
if errorlevel 1 goto :error

echo [2/4] Compilando a interface (Vite)...
call npm run build
if errorlevel 1 goto :error

echo [3/4] Instalando Electron Builder e MIDI nativo WinMM (@julusian/midi)...
call npm install --no-save --legacy-peer-deps electron electron-builder @julusian/midi
if errorlevel 1 goto :error

echo [4/4] Gerando executavel Windows (.exe)...
call npx electron-builder --config electron-builder.json --win --x64 --publish never
if errorlevel 1 goto :error

echo.
echo [OK] Executaveis com MIDI Nativo (WinMM) e ASIO4ALL gerados em "release\":
echo   - Instalador NSIS
echo   - NordStage4-Portable-x64.exe
echo.
if exist release explorer release
pause
exit /b 0

:error
echo.
echo [ERRO] Falha durante a compilacao. Veja as mensagens acima.
pause
exit /b 1
