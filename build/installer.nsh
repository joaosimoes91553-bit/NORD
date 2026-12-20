!macro customInstall
  ; Dedicated EN Stage IV plugin library directories
  CreateDirectory "$APPDATA\EN Stage IV\FactoryLibrary"
  CreateDirectory "$APPDATA\EN Stage IV\library"

  ; Extract Factory Content packaged in resources\library directly into plugin FactoryLibrary folder
  IfFileExists "$INSTDIR\resources\library\*.*" 0 _skipFactoryResources
    CopyFiles /SILENT "$INSTDIR\resources\library\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _skipFactoryResources:

  ; Also support optional multi-GB FactoryLibrary folder placed alongside Setup.exe
  IfFileExists "$EXEDIR\FactoryLibrary\*.*" 0 _skipFactorySidecar
    CopyFiles /SILENT "$EXEDIR\FactoryLibrary\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _skipFactorySidecar:
!macroend

!macro customUnInstall
  ; Remove extracted Factory Content cleanly while preserving user-imported library files
  RMDir /r "$APPDATA\EN Stage IV\FactoryLibrary"
!macroend
