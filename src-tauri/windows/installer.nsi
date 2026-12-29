; CodexVault per-user full installer. The old uninstaller is never executed.
Unicode true
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2
RequestExecutionLevel user
SetCompressor /SOLID lzma
!include MUI2.nsh
!include FileFunc.nsh
!include WordFunc.nsh
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}
!include "utils.nsh"
!include "{{installer_hooks}}"
!define VENDOR "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define VERSION "{{version}}"
!define BUNDLEID "{{bundle_id}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define APPKEY "Software\${VENDOR}\${PRODUCTNAME}"
!define EXE "{{main_binary_name}}.exe"
Name "{{product_name}}"
OutFile "{{out_file}}"
InstallDir "$LOCALAPPDATA\${PRODUCTNAME}"
InstallDirRegKey HKCU "${APPKEY}" ""
VIProductVersion "{{version_with_build}}"
VIAddVersionKey "ProductName" "{{product_name}}"
VIAddVersionKey "FileDescription" "{{product_name}} Setup"
VIAddVersionKey "LegalCopyright" "{{copyright}}"
VIAddVersionKey "FileVersion" "{{version}}"
VIAddVersionKey "ProductVersion" "{{version}}"
!define MUI_ICON "{{installer_icon}}"
!define MUI_UNICON "{{uninstaller_icon}}"
Var PreviousVersion
Var Upgrade
Var Passive
Var Stage
Var NoLinks

!define MUI_PAGE_CUSTOMFUNCTION_PRE DirectoryPage
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE FinishPage
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}

LangString WaitingForExit 2052 "正在等待 CodexVault 安全退出，随后自动覆盖安装…"
LangString WaitingForExit 1033 "Waiting for CodexVault to exit safely before updating..."
LangString CloseFirst 2052 "请先在托盘退出 CodexVault，再点「重试」。请等待正在执行的任务结束。"
LangString CloseFirst 1033 "Wait for active tasks and quit CodexVault from the tray, then retry."
LangString Newer 2052 "已安装更新的版本，已取消覆盖。"
LangString Newer 1033 "A newer version is installed. Downgrade cancelled."
LangString ReplaceError 2052 "无法替换程序文件。请检查目录权限和磁盘空间。"
LangString ReplaceError 1033 "Cannot replace application files. Check access and available space."

Function .onInit
  SetRegView 64
  SetShellVarContext current
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    StrCpy $Passive 1
  ${EndIf}
  ${GetOptions} $CMDLINE "/NS" $0
  ${IfNot} ${Errors}
    StrCpy $NoLinks 1
  ${EndIf}
  ReadRegStr $PreviousVersion HKCU "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $0 HKCU "${APPKEY}" ""
  ${If} $PreviousVersion != ""
  ${AndIf} $0 != ""
  ${AndIf} ${FileExists} "$0\${EXE}"
    ${VersionCompare} "$PreviousVersion" "${VERSION}" $1
    ${If} $1 == 1
      MessageBox MB_ICONSTOP "$(Newer)" /SD IDOK
      Abort
    ${EndIf}
    StrCpy $Upgrade 1
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function DirectoryPage
  ${If} $Upgrade == 1
  ${OrIf} $Passive == 1
    Abort
  ${EndIf}
FunctionEnd
Function FinishPage
  ${IfThen} $Passive == 1 ${|} Abort ${|}
FunctionEnd

!macro CheckIdle
  retry:
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\${PRODUCTNAME}.SingleInstance") p.r0'
    ${If} $0 P<> 0
      System::Call 'kernel32::CloseHandle(p r0)'
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseFirst)" /SD IDCANCEL IDRETRY retry
      SetErrorLevel 32
      Abort
    ${EndIf}
!macroend

!macro NewLink folder
  ${IfNot} ${FileExists} "${folder}\${PRODUCTNAME}.lnk"
    CreateShortcut "${folder}\${PRODUCTNAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icons\CodexVault-${VERSION}.ico"
    !insertmacro SetLnkAppUserModelId "${folder}\${PRODUCTNAME}.lnk"
  ${EndIf}
!macroend

!macro RemoveLink folder
  !insertmacro IsShortcutTarget "${folder}\${PRODUCTNAME}.lnk" "$INSTDIR\${EXE}"
  Pop $0
  ${IfThen} $0 == 1 ${|} Delete "${folder}\${PRODUCTNAME}.lnk" ${|}
!macroend

Section "CodexVault"
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ; A bare Windows installation may still need the WebView2 bootstrapper.
  ReadRegStr $1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ReadRegStr $2 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} "$1$2" == ""
    InitPluginsDir
    NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$PLUGINSDIR\webview2.exe"
    Pop $0
    ${IfThen} $0 != "success" ${|} Abort "WebView2 download failed" ${|}
    ExecWait '"$PLUGINSDIR\webview2.exe" /silent /install' $0
    ${IfThen} $0 != 0 ${|} Abort "WebView2 install failed" ${|}
  ${EndIf}

  ; Unpack beside the old executable, then replace in one same-volume rename.
  ClearErrors
  GetTempFileName $Stage "$INSTDIR"
  IfErrors failed
  File "/oname=$Stage" "{{main_binary_path}}"
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}
  IfErrors failed
  ; The replacement is staged. Never run the old uninstaller.
  upgrade_retry:
  System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\${PRODUCTNAME}.SingleInstance") p.r0'
  ${If} $0 P<> 0
    System::Call 'kernel32::CloseHandle(p r0)'
    ${If} $Upgrade == 1
      DetailPrint "$(WaitingForExit)"
      StrCpy $2 "cooperative"
      ${VersionCompare} "$PreviousVersion" "2.8.0" $1
      ${IfThen} $1 == 2 ${|} StrCpy $2 "legacy" ${|}
      ClearErrors
      ExecWait '"$Stage" --prepare-upgrade "$INSTDIR\${EXE}" $2' $1
    ${EndIf}
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\${PRODUCTNAME}.SingleInstance") p.r0'
    ${If} $0 P<> 0
      System::Call 'kernel32::CloseHandle(p r0)'
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseFirst)" /SD IDCANCEL IDRETRY upgrade_retry
      Delete "$Stage"
      SetErrorLevel 32
      Abort
    ${EndIf}
  ${EndIf}
  ClearErrors
  System::Call 'kernel32::MoveFileExW(w "$Stage", w "$INSTDIR\${EXE}", i 9) i.r0'
  StrCmp $0 0 failed
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "${APPKEY}" "" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "{{product_name}}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "{{manufacturer}}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" '"$INSTDIR"'
  WriteRegStr HKCU "${UNINSTKEY}" "MainBinaryName" "${EXE}"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTKEY}" "URLInfoAbout" "{{homepage}}"
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" {{estimated_size}}
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  ${If} $Upgrade != 1
  ${AndIf} $NoLinks != 1
    !insertmacro NewLink "$SMPROGRAMS"
    !insertmacro NewLink "$DESKTOP"
  ${EndIf}
  !insertmacro NSIS_HOOK_POSTINSTALL
  ; Remove only the previous managed version, never arbitrary files.
  ${If} $Upgrade == 1
  ${AndIf} $0 == 0
  ${AndIf} $PreviousVersion != "${VERSION}"
    ${VersionConvert} "$PreviousVersion" "" $1
    ${IfThen} $1 == $PreviousVersion ${|} Delete "$INSTDIR\icons\CodexVault-$1.ico" ${|}
  ${EndIf}
  ${If} $Passive == 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $0
    ${IfNot} ${Errors}
      Exec '"$INSTDIR\${EXE}"'
    ${EndIf}
    SetAutoClose true
  ${EndIf}
  Goto done
  failed:
    Delete "$Stage"
    MessageBox MB_ICONSTOP "$(ReplaceError)" /SD IDOK
    SetErrorLevel 1
    Abort
  done:
SectionEnd

Section "Uninstall"
  SetRegView 64
  SetShellVarContext current
  !insertmacro CheckIdle
  !insertmacro RemoveLink "$SMPROGRAMS"
  !insertmacro RemoveLink "$DESKTOP"
  Delete "$INSTDIR\${EXE}"
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}
  RMDir "$INSTDIR\icons"
  Delete "$INSTDIR\uninstall.exe"
  ReadRegStr $0 HKCU "${APPKEY}" ""
  ${If} "$0" == "$INSTDIR"
    DeleteRegKey HKCU "${UNINSTKEY}"
    DeleteRegValue HKCU "${APPKEY}" ""
    DeleteRegKey /ifempty HKCU "${APPKEY}"
  ${EndIf}
  RMDir "$INSTDIR"
SectionEnd
