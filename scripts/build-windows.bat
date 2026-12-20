@echo off
setlocal
title EN Stage IV - Build Executavel Windows 10+ (.exe) com MIDI Nativo

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/
  pause
  exit /b 1
)

echo [1/4] Instalando dependencias do projeto...
call npm install --legacy-peer-deps
if errorlevel 1 goto :error

echo [2/4] Indexando Factory Library e compilando a interface (Vite)...
call npm run library:index
if errorlevel 1 goto :error
call npm run build
if errorlevel 1 goto :error

echo [3/4] Instalando Electron 37 (Windows 10+), Builder e MIDI nativo WinMM (@julusian/midi)...
call npm install --no-save --legacy-peer-deps electron@^37.6.0 electron-builder@^26.0.12 @julusian/midi
if errorlevel 1 goto :error

echo [4/4] Gerando executavel Windows 10+ (.exe)...
call npx electron-builder --config electron-builder.json --win --x64 --publish never
if errorlevel 1 goto :error

echo.
echo [OK] Executaveis Windows 10+ com MIDI Nativo (WinMM) e ASIO4ALL gerados em "release\":
echo   - ENStageIV-Windows10+-Setup-x64.exe
echo   - ENStageIV-Windows10+-Portable-x64.exe
echo.
if exist release explorer release
pause
exit /b 0

:error
echo.
echo [ERRO] Falha durante a compilacao. Veja as mensagens acima.
pause
exit /b 1
