; The virtual camera (VCR-01): a small administrator installer of its own, carried inside the main installer.
; The camera filter is a DLL that other programs (also elevated ones) load, so it must live where only an
; administrator can write: never in the per-user program folder.
;
; Built by scripts/release/build-package.py: /DPRODUCT_NAME /DPRODUCT_VERSION /DDLL /DDLL_ID /DOUT_FILE
; Command line: /S   /APPDIR=<program folder that asked for it; its uninstaller may remove the camera>
;
; Every build of the DLL has its own folder (<DLL_ID>), so an update never writes over a DLL that a running
; program holds; the old folder goes away at once or at the next restart.
; Only our class id is registered or removed: the cameras of OBS, TikTok and others are not touched. The same
; class id serves a development registration (scripts/dev-vcam.ps1), so removal unregisters only when Windows
; still points into THIS folder.

Unicode true
SetCompressor lzma
RequestExecutionLevel admin
CRCCheck on

!include "LogicLib.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!insertmacro GetParameters
!insertmacro GetOptions

Name "${PRODUCT_NAME} Virtual Camera"
OutFile "${OUT_FILE}"

!define CLSID "{DEE60473-4952-402A-B810-1C10A8B62F1A}"
!define DLL_NAME "onframe-virtualcam-module64.dll"
!define KEY "SOFTWARE\${PRODUCT_NAME}\VirtualCamera"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_NAME}-VirtualCamera"
!define ROOT "$PROGRAMFILES64\${PRODUCT_NAME} Virtual Camera"

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Var AppDir

Function .onInit
  ${IfNot} ${RunningX64}
    SetErrorLevel 4
    Quit
  ${EndIf}
  SetRegView 64
  StrCpy $AppDir ""
  ${GetParameters} $R0
  ${GetOptions} $R0 "/APPDIR=" $AppDir
  ClearErrors
FunctionEnd

Section
  StrCpy $INSTDIR "${ROOT}"
  SetOutPath "$INSTDIR\${DLL_ID}"
  ${IfNot} ${FileExists} "$INSTDIR\${DLL_ID}\${DLL_NAME}" ; the same build may be in use: keep it
    File "/oname=${DLL_NAME}" "${DLL}"
  ${EndIf}
  ${DisableX64FSRedirection}
  ExecWait '"$SYSDIR\regsvr32.exe" /s "$INSTDIR\${DLL_ID}\${DLL_NAME}"' $0
  ${EnableX64FSRedirection}
  ${If} $0 != 0
    DetailPrint "Registering the camera failed ($0)."
    SetErrorLevel 5
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${KEY}" "DllId" "${DLL_ID}"
  WriteRegStr HKLM "${KEY}" "AppDir" "$AppDir"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME} Virtual Camera"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ; older builds: removed now, or at the next restart when a program still holds them
  FindFirst $1 $2 "$INSTDIR\*.*"
  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    StrCmp $2 "${DLL_ID}" next
    ${If} ${FileExists} "$INSTDIR\$2\${DLL_NAME}"
      Delete /REBOOTOK "$INSTDIR\$2\${DLL_NAME}"
      RMDir /REBOOTOK "$INSTDIR\$2"
    ${EndIf}
    next:
    FindNext $1 $2
    Goto loop
  done:
  FindClose $1
  SetRebootFlag false
SectionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

Section "Uninstall"
  ; $INSTDIR is where this uninstaller lies; anything else is refused
  ${If} $INSTDIR != "${ROOT}"
    SetErrorLevel 4
    Quit
  ${EndIf}
  ReadRegStr $3 HKCR "CLSID\${CLSID}\InprocServer32" ""
  StrLen $4 "$INSTDIR\"
  StrCpy $5 $3 $4
  FindFirst $1 $2 "$INSTDIR\*.*"
  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    ${If} ${FileExists} "$INSTDIR\$2\${DLL_NAME}"
      ${If} $3 == "$INSTDIR\$2\${DLL_NAME}"
        ${DisableX64FSRedirection}
        ExecWait '"$SYSDIR\regsvr32.exe" /u /s "$3"' $0
        ${EnableX64FSRedirection}
      ${EndIf}
      Delete /REBOOTOK "$INSTDIR\$2\${DLL_NAME}"
      RMDir /REBOOTOK "$INSTDIR\$2"
    ${EndIf}
    next:
    FindNext $1 $2
    Goto loop
  done:
  FindClose $1
  Delete "$INSTDIR\uninstall.exe"
  RMDir /REBOOTOK "$INSTDIR"
  DeleteRegKey HKLM "${KEY}"
  DeleteRegKey /ifempty HKLM "SOFTWARE\${PRODUCT_NAME}"
  DeleteRegKey HKLM "${UNINST_KEY}"
  SetRebootFlag false
SectionEnd
