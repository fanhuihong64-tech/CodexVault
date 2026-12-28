; Tauri owns shortcut creation, AppUserModelID and removal of the versioned ICO.
; Repair links even for silent installs. The GUI repeats the idempotent check
; for desktop shortcuts created later by the interactive finish page.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" '"$INSTDIR\icons\CodexVault-${VERSION}.ico",0'
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --refresh-shell-icons' $0
  DetailPrint "CodexVault shell refresh: $0"
!macroend
