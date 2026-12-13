; electron-builder includes this file in the Windows installer (nsis.include
; defaults to build/installer.nsh).
;
; Rename to Afandi Coder (2026-12-09). The appId did not change, so the new
; installer finds the old install's folder in the registry
; (...\Programs\Munder Difflin). Left alone, the directory page would then
; append the new name and install into ...\Munder Difflin\Afandi Coder. So an
; install folder that ends in "\Munder Difflin" becomes the sibling
; "\Afandi Coder" before the page shows. The old version is still found by its
; uninstall entry and removed from its own folder (with --updated, which keeps
; the data in %APPDATA%\munder-difflin), as on any upgrade.
!macro customInit
  Push $R8
  Push $R9
  StrCpy $R9 $INSTDIR "" -15
  ${if} $R9 == "\Munder Difflin"
    StrCpy $R8 $INSTDIR -15
    StrCpy $INSTDIR "$R8\${APP_FILENAME}"
  ${endIf}
  Pop $R9
  Pop $R8
!macroend
