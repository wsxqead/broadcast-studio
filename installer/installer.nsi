; Installer for the desktop app (Phase 7, D-76/D-78, docs/35). Built by scripts/release/build-package.py, which passes:
;   /DPRODUCT_NAME /DPRODUCT_VERSION /DPRODUCT_ID /DPUBLISHER /DINSTALL_DIR_NAME /DDATA_NAME /DPACKAGE_DIR /DOUT_FILE /DPAYLOAD_MB
; Per-user install (no administrator rights). Name, publisher, version and folder names come ONLY from product.json.
;
; Command line (silent and update flows):
;   /S                 silent            /D=<dir>   install folder (must be last, no quotes)
;   /UPDATE            started by the program's updater: minimal UI, relaunch afterwards
;   /WAITPID=<pid>     wait for that process to exit first
;   /NOINTEGRATION     no registry entries, no shortcuts (isolated automated tests)
;   /ALLOWDOWNGRADE    allow installing an older version (never implied by /S)
;   /VCAM              also install the virtual camera (asks for administrator approval; see vcam.nsi)
; Exit codes: 0 ok, 2 program is running, 3 downgrade refused, 4 unsafe folder, 5 upgrade failed and was rolled back, 6 not enough disk space.

Unicode true
!ifdef FAST
  SetCompressor zlib ; test builds: quick to make, larger
!else
  SetCompressor /SOLID lzma
  SetCompressorDictSize 64
!endif
RequestExecutionLevel user
ManifestDPIAware true
CRCCheck on
SetDatablockOptimize on

!ifndef PRODUCT_NAME
  !error "build with scripts/release/build-package.py"
!endif
!if "${DATA_NAME}" == ""
  !error "DATA_NAME must not be empty (it is used in a delete path)"
!endif

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "safe_rmdir.nsh"
!include "Sections.nsh"
!insertmacro SAFE_RMDIR_FUNC ""
!insertmacro SAFE_RMDIR_FUNC "un."
!insertmacro GetParameters
!insertmacro GetOptions
!insertmacro GetRoot
!insertmacro DriveSpace
!insertmacro DirState
!insertmacro WordFind
!insertmacro VersionCompare
!insertmacro un.GetParameters
!insertmacro un.GetOptions
!insertmacro un.WordFind

Name "${PRODUCT_NAME}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${INSTALL_DIR_NAME}"
BrandingText "${PRODUCT_NAME} ${PRODUCT_VERSION}"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_ID}"
!ifndef APP_MUTEX
  !error "APP_MUTEX is passed by scripts/release/build-package.py"
!endif
!define APP_EXE "runtime\bin\64bit\broadcast-studio-desktop.exe"
!if "${VCAM_SETUP}" == ""
  !error "VCAM_SETUP is passed by scripts/release/build-package.py"
!endif
!define VCAM_KEY "SOFTWARE\${PRODUCT_NAME}\VirtualCamera"

Var Updating
Var NoIntegration
Var AllowDowngrade
Var NoRelaunch
Var OldVersion
Var Moved
Var RbFail

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_PARAMETERS "--qt"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${PRODUCT_NAME}"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdating
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdating
!insertmacro MUI_PAGE_COMPONENTS
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdating
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckInstDir
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfUpdating
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "English"

; ---------------------------------------------------------------- helpers

Function SkipIfUpdating
  ${If} $Updating == 1
    Abort
  ${EndIf}
FunctionEnd

Function Quit2
  ; $0 = exit code
  SetErrorLevel $0
  Quit
FunctionEnd

Function AppRunning ; -> $0 = 1 when the program's single-instance mutex exists
  System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "${APP_MUTEX}") p .r1'
  ${If} $1 != 0
    System::Call 'kernel32::CloseHandle(p r1)'
    StrCpy $0 1
  ${Else}
    StrCpy $0 0
    ; A named instance (WP2) holds this one instead of the single-instance mutex.
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "${APP_MUTEX}-Running") p .r1'
    ${If} $1 != 0
      System::Call 'kernel32::CloseHandle(p r1)'
      StrCpy $0 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Function WaitForPid ; $0 = pid; waits up to 60 s
  ${If} $0 != ""
    System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i r0) p .r1'
    ${If} $1 != 0
      System::Call 'kernel32::WaitForSingleObject(p r1, i 60000) i .r2'
      System::Call 'kernel32::CloseHandle(p r1)'
    ${EndIf}
  ${EndIf}
FunctionEnd

; Folder rules: always inside a folder named ${INSTALL_DIR_NAME}; never a drive root or a well-known user folder;
; an existing folder must be empty or already one of our installs.
Function ValidateDir ; $INSTDIR -> $0 = "" ok / message
  StrCpy $0 ""
  ; append the product folder unless the path already ends with it
  StrLen $2 "${INSTALL_DIR_NAME}"
  StrCpy $3 $INSTDIR "" -$2
  ${If} $3 != "${INSTALL_DIR_NAME}"
    StrCpy $INSTDIR "$INSTDIR\${INSTALL_DIR_NAME}"
  ${EndIf}
  ; no relative parts, no odd characters
  ${WordFind} "$INSTDIR" ".." "E+1" $4
  ${IfNot} ${Errors}
    StrCpy $0 "The folder must not contain '..'."
    Return
  ${EndIf}
  ClearErrors
  StrLen $2 $INSTDIR
  ${If} $2 < 6
    StrCpy $0 "The folder is not allowed."
    Return
  ${EndIf}
  ${DirState} "$INSTDIR" $5
  ${If} $5 == 1
    ; ours: the file list, or the journal of an upgrade that was interrupted before the list was put back
    IfFileExists "$INSTDIR\install-manifest.txt" ours 0
    IfFileExists "$INSTDIR\install-state.txt" ours 0
    StrCpy $0 "The folder is not empty and is not an installation of ${PRODUCT_NAME}."
    Return
    ours:
  ${EndIf}
FunctionEnd

Function CheckInstDir
  Call ValidateDir
  ${If} $0 != ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "$0"
    Abort
  ${EndIf}
FunctionEnd

Function ReadOldVersion ; -> $OldVersion ("" when none), reads the first line "# version=x" of the file list
  StrCpy $OldVersion ""
  IfFileExists "$INSTDIR\install-manifest.txt" 0 done
  FileOpen $6 "$INSTDIR\install-manifest.txt" r
  FileRead $6 $7
  FileClose $6
  StrCpy $8 $7 10
  ${If} $8 == "# version="
    StrCpy $OldVersion $7 "" 10
    ; trim CR/LF
    trim:
    StrCpy $9 $OldVersion 1 -1
    ${If} $9 == "$\n"
    ${OrIf} $9 == "$\r"
      StrCpy $OldVersion $OldVersion -1
      Goto trim
    ${EndIf}
  ${EndIf}
  done:
FunctionEnd

Function BaseVersion ; $0 = "1.2.3-dev" -> $0 = "1.2.3"
  ${WordFind} "$0" "-" "+1" $0
FunctionEnd

Function WriteJournal ; $0 = state
  FileOpen $6 "$INSTDIR\install-state.txt" w
  FileWrite $6 "$0$\r$\n"
  FileClose $6
FunctionEnd

; Moves one managed entry current -> previous with retries (anti-virus scans make sharing violations common).
Function MoveToPrevious ; $0 = name
  StrCpy $1 0
  retry:
    ClearErrors
    Rename "$INSTDIR\$0" "$INSTDIR\previous\$0"
    ${IfNot} ${Errors}
      Return
    ${EndIf}
    IntOp $1 $1 + 1
    ${If} $1 < 12
      Sleep 500
      Goto retry
    ${EndIf}
  SetErrors
FunctionEnd

Function MoveBack ; $0 = name (previous -> current); sets $RbFail=1 when a step failed
  ${If} ${FileExists} "$INSTDIR\previous\$0"
    ${If} ${FileExists} "$INSTDIR\$0"
      ; partial new content of the failed upgrade
      Push "$INSTDIR\$0"
      Call SafeRmDir
      Delete "$INSTDIR\$0"
    ${EndIf}
    ClearErrors
    Rename "$INSTDIR\previous\$0" "$INSTDIR\$0"
    ${If} ${Errors}
      StrCpy $RbFail 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Function RollbackUpgrade ; restores everything that was moved to previous folder
  StrCpy $RbFail 0
  StrCpy $0 "runtime"
  Call MoveBack
  StrCpy $0 "ui"
  Call MoveBack
  StrCpy $0 "assets"
  Call MoveBack
  StrCpy $0 "licenses"
  Call MoveBack
  StrCpy $0 "THIRD_PARTY_NOTICES.txt"
  Call MoveBack
  StrCpy $0 "install-manifest.txt"
  Call MoveBack
  ; keep previous\ and the journal when anything could not be put back: the next run tries again
  ${If} $RbFail == 0
    Delete "$INSTDIR\install-state.txt"
  ${EndIf}
FunctionEnd

; An upgrade that was killed half way (power loss, task manager) leaves install-state.txt behind.
Function RecoverInterrupted
  IfFileExists "$INSTDIR\install-state.txt" 0 done
  ${If} ${FileExists} "$INSTDIR\previous"
    Call RollbackUpgrade ; every entry is handled on its own condition, so a half-finished move is safe
    ${If} $RbFail == 1
      StrCpy $0 5
      Call Quit2
    ${EndIf}
  ${Else}
    Delete "$INSTDIR\install-state.txt"
  ${EndIf}
  done:
FunctionEnd

Function WebView2Present ; -> $0 = 1/0
  StrCpy $0 0
  SetRegView 32
  ReadRegStr $1 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  SetRegView 64
  ${If} $1 == ""
    ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${EndIf}
  ${If} $1 != ""
  ${AndIf} $1 != "0.0.0.0"
    StrCpy $0 1
  ${EndIf}
FunctionEnd

; Off by default: it changes the whole PC and needs administrator approval. Declining leaves the program
; installed without the camera. An update only asks again when a camera is installed and its DLL changed.
Section /o "Virtual camera (administrator)" SecVcam
SectionEnd

; ---------------------------------------------------------------- start

Function .onInit
  StrCpy $Updating 0
  StrCpy $NoIntegration 0
  StrCpy $AllowDowngrade 0
  StrCpy $NoRelaunch 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $Updating 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/NOINTEGRATION" $R1
  ${IfNot} ${Errors}
    StrCpy $NoIntegration 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/NORELAUNCH" $R1
  ${IfNot} ${Errors}
    StrCpy $NoRelaunch 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/ALLOWDOWNGRADE" $R1
  ${IfNot} ${Errors}
    StrCpy $AllowDowngrade 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/VCAM" $R1
  ${IfNot} ${Errors}
    !insertmacro SelectSection ${SecVcam}
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/WAITPID=" $0
  ${IfNot} ${Errors}
    Call WaitForPid
  ${EndIf}
  ClearErrors

  ; an existing installation (registry) is the default folder
  ${If} $INSTDIR == "$LOCALAPPDATA\Programs\${INSTALL_DIR_NAME}"
    ReadRegStr $2 HKCU "${UNINST_KEY}" "InstallLocation"
    ${If} $2 != ""
      StrCpy $INSTDIR $2
    ${EndIf}
  ${EndIf}

  Call ValidateDir
  ${If} $0 != ""
    ${If} ${Silent}
      StrCpy $0 4
      Call Quit2
    ${EndIf}
    ; interactive: the directory page asks again
  ${EndIf}

  ; the program must not be running (also covers CEF helper processes started by it: they exit with it)
  retryrun:
  Call AppRunning
  ${If} $0 == 1
    ${If} ${Silent}
      StrCpy $0 2
      Call Quit2
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${PRODUCT_NAME} is running. Close it, then choose Retry." IDRETRY retryrun
      StrCpy $0 2
      Call Quit2
    ${EndIf}
  ${EndIf}

  Call RecoverInterrupted
  Call ReadOldVersion
  ${If} $OldVersion != ""
    StrCpy $0 "$OldVersion"
    Call BaseVersion
    StrCpy $3 $0
    StrCpy $0 "${PRODUCT_VERSION}"
    Call BaseVersion
    ${VersionCompare} "$0" "$3" $4 ; 0 equal, 1 new > old, 2 new < old
    ${If} $4 == 2
      ${If} $AllowDowngrade == 1
        ; explicit switch
      ${ElseIf} ${Silent}
        StrCpy $0 3
        Call Quit2
      ${Else}
        MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Version $OldVersion is installed; this installer is older (${PRODUCT_VERSION}). Install the older version anyway?" IDYES +3
        StrCpy $0 3
        Call Quit2
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; WebView2: guidance only (the runtime is Microsoft's, not bundled)
  Call WebView2Present
  ${If} $0 == 0
  ${AndIfNot} ${Silent}
    MessageBox MB_OK|MB_ICONINFORMATION "The Microsoft Edge WebView2 Runtime was not found. ${PRODUCT_NAME} needs it to show its window.$\r$\nInstall the Evergreen runtime from https://developer.microsoft.com/microsoft-edge/webview2/ (Microsoft; usually already part of Windows 11 / Edge)."
  ${EndIf}

  ; disk space: the new files are written next to the old ones that are moved aside (same drive)
  ${GetRoot} "$INSTDIR" $2
  ${DriveSpace} "$2\" "/D=F /S=M" $3
  IntOp $4 ${PAYLOAD_MB} * 12
  IntOp $4 $4 / 10
  ${If} $3 < $4
    ${If} ${Silent}
      StrCpy $0 6
      Call Quit2
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "Not enough free disk space on $2 (about $4 MB needed)."
      StrCpy $0 6
      Call Quit2
    ${EndIf}
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------- install

Section "Program files" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  StrCpy $Moved 0
  ${If} ${FileExists} "$INSTDIR\install-manifest.txt"
    ; upgrade: move the old program aside (same drive, cheap), journal first
    Push "$INSTDIR\previous"
    Call SafeRmDir
    ${If} ${FileExists} "$INSTDIR\previous"
      DetailPrint "Could not clear the old backup folder."
      StrCpy $0 5
      Call Quit2
    ${EndIf}
    CreateDirectory "$INSTDIR\previous"
    StrCpy $0 "moving"
    Call WriteJournal
    StrCpy $9 0
    ${ForEach} $R5 1 6 + 1
      ${Select} $R5
        ${Case} 1
          StrCpy $0 "runtime"
        ${Case} 2
          StrCpy $0 "ui"
        ${Case} 3
          StrCpy $0 "assets"
        ${Case} 4
          StrCpy $0 "licenses"
        ${Case} 5
          StrCpy $0 "THIRD_PARTY_NOTICES.txt"
        ${Case} 6
          StrCpy $0 "install-manifest.txt"
      ${EndSelect}
      ${If} ${FileExists} "$INSTDIR\$0"
        Call MoveToPrevious
        ${If} ${Errors}
          StrCpy $9 1
          ${ExitFor}
        ${EndIf}
      ${EndIf}
    ${Next}
    ${If} $9 == 1
      DetailPrint "Could not move the old program aside (a file is in use). Restoring."
      Call RollbackUpgrade
      ${If} $RbFail == 0
        Push "$INSTDIR\previous"
        Call SafeRmDir
      ${EndIf}
      StrCpy $0 5
      Call Quit2
    ${EndIf}
    FileOpen $6 "$INSTDIR\previous\version.txt" w
    FileWrite $6 "$OldVersion"
    FileClose $6
    StrCpy $0 "moved"
    Call WriteJournal
    StrCpy $Moved 1
  ${EndIf}

  SetOverwrite on
  ClearErrors
  File /r "${PACKAGE_DIR}\*.*"
  ${If} ${Errors}
    DetailPrint "Copying failed."
    Abort
  ${EndIf}

  ; consistency check before the upgrade counts as done
  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXE}"
    DetailPrint "The new program is incomplete."
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\uninstall.exe"
  Delete "$INSTDIR\install-state.txt"

  ${If} $NoIntegration == 0
    WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME}"
    WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
    WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PUBLISHER}"
    WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" '"$INSTDIR\${APP_EXE}"'
    WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
    WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
    WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
    WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" ${PAYLOAD_MB}000
    SetShellVarContext current
    CreateShortcut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXE}" "--qt" "$INSTDIR\${APP_EXE}" 0
  ${EndIf}
SectionEnd

Section "Desktop shortcut" SecDesktop
  ${If} $NoIntegration == 0
  ${AndIf} $Updating == 0
    SetShellVarContext current
    CreateShortcut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXE}" "--qt" "$INSTDIR\${APP_EXE}" 0
  ${EndIf}
SectionEnd

Function VcamSetup ; runs after the program files are in place
  SetRegView 64
  ReadRegStr $1 HKLM "${VCAM_KEY}" "DllId"
  SetRegView 32
  StrCpy $2 0
  ${If} ${SectionIsSelected} ${SecVcam}
    StrCpy $2 1
  ${EndIf}
  ${If} $1 != ""
  ${AndIf} $1 != "${VCAM_DLL_ID}"
  ${AndIf} $NoIntegration == 0
    StrCpy $2 1
  ${EndIf}
  ${If} $2 != 1
    Return
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\vcam-setup.exe" "${VCAM_SETUP}"
  ClearErrors
  ExecShellWait "runas" "$PLUGINSDIR\vcam-setup.exe" '/S /APPDIR=$INSTDIR'
  ${If} ${Errors}
    DetailPrint "The virtual camera was not installed (administrator approval was not given)."
    ClearErrors
  ${EndIf}
FunctionEnd

Function .onInstFailed
  ; a failed copy: put the previous version back (fresh installs: remove what was copied)
  ${If} ${FileExists} "$INSTDIR\previous\install-manifest.txt"
    Call RollbackUpgrade
    ${If} $RbFail == 0
      Push "$INSTDIR\previous"
      Call SafeRmDir
    ${EndIf}
  ${Else}
    Push "$INSTDIR\runtime"
    Call SafeRmDir
    Push "$INSTDIR\ui"
    Call SafeRmDir
    Push "$INSTDIR\assets"
    Call SafeRmDir
    Push "$INSTDIR\licenses"
    Call SafeRmDir
    Delete "$INSTDIR\install-manifest.txt"
  ${EndIf}
  Delete "$INSTDIR\install-state.txt"
  SetErrorLevel 5
FunctionEnd

Function .onInstSuccess
  Call VcamSetup
  ${If} $Updating == 1
  ${AndIf} $NoRelaunch == 0
    Exec '"$INSTDIR\${APP_EXE}" --qt'
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------- uninstall

Function un.AppRunning
  System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "${APP_MUTEX}") p .r1'
  ${If} $1 != 0
    System::Call 'kernel32::CloseHandle(p r1)'
    StrCpy $0 1
  ${Else}
    StrCpy $0 0
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "${APP_MUTEX}-Running") p .r1'
    ${If} $1 != 0
      System::Call 'kernel32::CloseHandle(p r1)'
      StrCpy $0 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.SafeRel ; $0 = relative path from the file list -> $1 = 1 when it may be used
  StrCpy $1 1
  StrCmp $0 "" bad
  StrCpy $2 $0 1
  StrCmp $2 "\" bad
  StrCmp $2 "/" bad
  StrCpy $2 $0 2 1
  StrCmp $2 ":\" bad
  StrCpy $2 $0 1 1
  StrCmp $2 ":" bad
  ${un.WordFind} "$0" ".." "E+1" $3
  ${IfNot} ${Errors}
    Goto bad
  ${EndIf}
  ClearErrors
  Return
  bad:
  ClearErrors
  StrCpy $1 0
FunctionEnd

Function un.MoveSwap ; $0 = name: current <-> previous (for /ROLLBACK); every step checked, sets $RbFail
  ${If} $RbFail == 1
    Return
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\previous\$0"
    ClearErrors
    Rename "$INSTDIR\$0" "$INSTDIR\rollback-tmp\$0"
    ${If} ${Errors}
      StrCpy $RbFail 1
      Return
    ${EndIf}
    Rename "$INSTDIR\previous\$0" "$INSTDIR\$0"
    ${If} ${Errors}
      Rename "$INSTDIR\rollback-tmp\$0" "$INSTDIR\$0" ; put the current one back
      StrCpy $RbFail 1
      Return
    ${EndIf}
    Rename "$INSTDIR\rollback-tmp\$0" "$INSTDIR\previous\$0"
    ${If} ${Errors}
      StrCpy $RbFail 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.ValidInstDir ; $0 = 1 when $INSTDIR is one of our installs (name, file list)
  StrCpy $0 0
  StrLen $2 "${INSTALL_DIR_NAME}"
  StrCpy $3 $INSTDIR "" -$2
  ${If} $3 == "${INSTALL_DIR_NAME}"
  ${AndIf} ${FileExists} "$INSTDIR\install-manifest.txt"
    StrCpy $0 1
  ${EndIf}
FunctionEnd

Function un.onInit
  StrCpy $RbFail 0
  ${un.GetParameters} $R0
  ClearErrors
  ${un.GetOptions} $R0 "/ROLLBACK" $R1
  ${IfNot} ${Errors}
    ; swap the current version with previous\ (a second run swaps back)
    Call un.AppRunning
    ${If} $0 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCT_NAME} is running. Close it first."
      SetErrorLevel 2
      Quit
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\previous\install-manifest.txt"
      MessageBox MB_OK|MB_ICONEXCLAMATION "There is no previous version to go back to."
      SetErrorLevel 3
      Quit
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\install-state.txt"
      SetErrorLevel 5
      Quit
    ${EndIf}
    Call un.ValidInstDir
    ${If} $0 != 1
      SetErrorLevel 4
      Quit
    ${EndIf}
    StrCpy $RbFail 0
    CreateDirectory "$INSTDIR\rollback-tmp"
    StrCpy $0 "runtime"
    Call un.MoveSwap
    StrCpy $0 "ui"
    Call un.MoveSwap
    StrCpy $0 "assets"
    Call un.MoveSwap
    StrCpy $0 "licenses"
    Call un.MoveSwap
    StrCpy $0 "THIRD_PARTY_NOTICES.txt"
    Call un.MoveSwap
    StrCpy $0 "install-manifest.txt"
    Call un.MoveSwap
    RMDir "$INSTDIR\rollback-tmp" ; empty on success; never recursive
    ${If} $RbFail == 1
      SetErrorLevel 5
      Quit
    ${EndIf}
    FileOpen $6 "$INSTDIR\install-manifest.txt" r
    FileRead $6 $7
    FileClose $6
    StrCpy $8 $7 "" 10
    ${If} $8 != ""
      ; registry shows the version now installed (first line "# version=x")
      ${un.WordFind} "$8" "$\r" "+1" $8
      ${un.WordFind} "$8" "$\n" "+1" $8
      ReadRegStr $9 HKCU "${UNINST_KEY}" "InstallLocation"
      ${If} $9 != ""
        WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "$8"
      ${EndIf}
    ${EndIf}
    Quit
  ${EndIf}
FunctionEnd

Section "Uninstall"
  Call un.AppRunning
  ${If} $0 == 1
    SetErrorLevel 2
    ${If} ${Silent}
      Quit
    ${EndIf}
    MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCT_NAME} is running. Close it first."
    Quit
  ${EndIf}
  StrLen $2 $INSTDIR
  ${If} $2 < 6
    SetErrorLevel 4
    Quit
  ${EndIf}
  Call un.ValidInstDir
  ${If} $0 != 1
    ; not one of our installations: delete nothing at all
    SetErrorLevel 4
    Quit
  ${EndIf}
  ; the camera goes with the installation that asked for it (an isolated copy elsewhere leaves it alone)
  SetRegView 64
  ReadRegStr $2 HKLM "${VCAM_KEY}" "AppDir"
  SetRegView 32
  ${If} $2 == $INSTDIR
  ${AndIf} ${FileExists} "$PROGRAMFILES64\${PRODUCT_NAME} Virtual Camera\uninstall.exe"
    ClearErrors
    ExecShellWait "runas" "$PROGRAMFILES64\${PRODUCT_NAME} Virtual Camera\uninstall.exe" "/S"
    ${If} ${Errors}
      DetailPrint "The virtual camera stays: remove it in Windows Settings > Apps."
      ClearErrors
    ${EndIf}
  ${EndIf}

  ; delete exactly the files the installer listed ("F|relative"), then empty folders ("D|relative", deepest first)
  FileOpen $4 "$INSTDIR\install-manifest.txt" r
  loop:
    FileRead $4 $5
    ${If} $5 == ""
      Goto done
    ${EndIf}
    ${un.WordFind} "$5" "$\r" "+1" $5
    ${un.WordFind} "$5" "$\n" "+1" $5
    StrCpy $6 $5 2
    StrCpy $0 $5 "" 2
    ${If} $6 == "F|"
      Call un.SafeRel
      ${If} $1 == 1
        Delete "$INSTDIR\$0"
      ${EndIf}
    ${ElseIf} $6 == "D|"
      Call un.SafeRel
      ${If} $1 == 1
        RMDir "$INSTDIR\$0"
      ${EndIf}
    ${EndIf}
    Goto loop
  done:
  FileClose $4

  Push "$INSTDIR\previous"
  Call un.SafeRmDir
  Delete "$INSTDIR\install-manifest.txt"
  Delete "$INSTDIR\install-state.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR" ; only when empty (user files are never removed)

  ; shortcuts and the registry entry only when they belong to THIS folder (an isolated test copy must not
  ; remove the entries of a real installation elsewhere)
  SetShellVarContext current
  ReadRegStr $2 HKCU "${UNINST_KEY}" "InstallLocation"
  ${If} $2 == $INSTDIR
    Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
    Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
    DeleteRegKey HKCU "${UNINST_KEY}"
  ${EndIf}

  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your settings, profiles, logs, crash dumps and browser-dock data?$\r$\n(Recordings in your Videos folder are never deleted.)" IDNO keepdata
    Push "$APPDATA\${DATA_NAME}"
    Call un.SafeRmDir
    Push "$LOCALAPPDATA\${DATA_NAME}"
    Call un.SafeRmDir
    keepdata:
    MessageBox MB_OK|MB_ICONINFORMATION "Stream keys stay in the Windows Credential Manager (Control Panel > Credential Manager > Windows Credentials, entries starting with '${DATA_NAME}/'). They are never deleted automatically; remove them there if you want."
  ${EndIf}
SectionEnd
