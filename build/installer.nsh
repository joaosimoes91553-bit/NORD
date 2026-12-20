; ---------------------------------------------------------------------------
; EN Stage IV - Factory Content NSIS hooks
; Extracts bundled resources\library (and optional sidecar FactoryLibrary\)
; into %APPDATA%\EN Stage IV\FactoryLibrary, matching electron\main.cjs.
; ---------------------------------------------------------------------------
!macro customInstall
  CreateDirectory "$APPDATA\EN Stage IV"
  CreateDirectory "$APPDATA\EN Stage IV\library"

  ; 1) Bundled Factory Content: resources\library -> %APPDATA%\EN Stage IV\FactoryLibrary
  IfFileExists "$INSTDIR\resources\library\*.*" 0 _enFactoryDone
    ; Clean install on same volume: move instantly without duplicating disk space
    IfFileExists "$APPDATA\EN Stage IV\FactoryLibrary\*.*" _enFactoryCopy 0
      ClearErrors
      Rename "$INSTDIR\resources\library" "$APPDATA\EN Stage IV\FactoryLibrary"
      IfErrors _enFactoryCopy _enFactoryDone
  _enFactoryCopy:
    ; Reinstall/update or cross-drive install: ensure target exists and copy over
    CreateDirectory "$APPDATA\EN Stage IV\FactoryLibrary"
    ClearErrors
    CopyFiles /SILENT "$INSTDIR\resources\library\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _enFactoryDone:
  CreateDirectory "$APPDATA\EN Stage IV\FactoryLibrary"

  ; 2) Optional multi-GB sidecar FactoryLibrary folder next to Setup.exe
  IfFileExists "$EXEDIR\FactoryLibrary\*.*" 0 _enFactorySidecarDone
    CopyFiles /SILENT "$EXEDIR\FactoryLibrary\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _enFactorySidecarDone:
!macroend

!macro customUnInstall
  ; Remove extracted Factory Content while preserving user-imported files in library folder
  RMDir /r "$APPDATA\EN Stage IV\FactoryLibrary"
!macroend
