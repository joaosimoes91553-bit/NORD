; ---------------------------------------------------------------------------
; EN Stage IV - Factory Content
; Os timbres de fábrica vão dentro do instalador (resources\library) e são
; extraídos para a pasta própria do app: %APPDATA%\EN Stage IV\FactoryLibrary
; (o mesmo caminho que electron\main.cjs procura na inicialização).
; ---------------------------------------------------------------------------
!macro customInstall
  CreateDirectory "$APPDATA\EN Stage IV"
  CreateDirectory "$APPDATA\EN Stage IV\library"

  ; 1) Conteúdo embutido no pacote: resources\library -> FactoryLibrary
  IfFileExists "$INSTDIR\resources\library\*.*" 0 _enFactoryDone
    ; Instalação limpa: move a pasta inteira. No mesmo disco é instantâneo e
    ; não duplica o espaço (importante com centenas de MB de .npno).
    IfFileExists "$APPDATA\EN Stage IV\FactoryLibrary\*.*" _enFactoryCopy 0
      ClearErrors
      Rename "$INSTDIR\resources\library" "$APPDATA\EN Stage IV\FactoryLibrary"
      IfErrors _enFactoryCopy _enFactoryDone
  _enFactoryCopy:
    ; Reinstalação/atualização, ou app instalado em outro disco: copia por cima.
    ; Na primeira abertura o app confere os tamanhos e apaga a cópia duplicada.
    ClearErrors
    CopyFiles /SILENT "$INSTDIR\resources\library\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _enFactoryDone:
  CreateDirectory "$APPDATA\EN Stage IV\FactoryLibrary"

  ; 2) Packs extras (vários GB) ao lado do Setup.exe: pasta FactoryLibrary\ com a
  ;    mesma estrutura PIANO\Upright\*.npno etc.
  IfFileExists "$EXEDIR\FactoryLibrary\*.*" 0 _enFactorySidecarDone
    CopyFiles /SILENT "$EXEDIR\FactoryLibrary\*.*" "$APPDATA\EN Stage IV\FactoryLibrary"
  _enFactorySidecarDone:
!macroend

!macro customUnInstall
  ; Remove só o conteúdo de fábrica; os arquivos importados pelo usuário (pasta library) ficam.
  RMDir /r "$APPDATA\EN Stage IV\FactoryLibrary"
!macroend
