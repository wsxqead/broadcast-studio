; Phase 8: recursive delete that never follows a reparse point (junction, directory symlink).
; Measured on NSIS 3.11 (docs/35 section 11): the built-in `RMDir /r` FOLLOWS a junction and deletes the
; files of the folder it points to. A user who put a junction inside the program or data folder
; (or malware that did) could therefore make an uninstall or a rollback delete files elsewhere.
;
; Usage:   Push "C:\folder\to\remove"
;          Call SafeRmDir          (in the uninstaller: Call un.SafeRmDir)
; A reparse point found inside the tree is removed as a LINK only (its target is untouched).
; If the folder itself is a reparse point only the link is removed. Missing folder: no effect.
; Web analogy: `rm -rf` that never dereferences symlinks (like `rm -rf` on a symlink vs `rm -rf link/`).
!macro SAFE_RMDIR_FUNC un
Function ${un}SafeRmDir
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  System::Call 'kernel32::GetFileAttributesW(w R0) i .R3'
  StrCmp $R3 -1 sr_done ; does not exist
  IntOp $R2 $R3 & 0x400
  StrCmp $R2 0 sr_walk
  RMDir "$R0"  ; the link itself (junction / directory symlink)
  Delete "$R0" ; file symlink
  Goto sr_done
  sr_walk:
  FindFirst $R1 $R2 "$R0\*.*"
  sr_loop:
    StrCmp $R2 "" sr_end
    StrCmp $R2 "." sr_next
    StrCmp $R2 ".." sr_next
    System::Call 'kernel32::GetFileAttributesW(w "$R0\$R2") i .R3'
    IntOp $R4 $R3 & 0x400 ; reparse point
    IntOp $R5 $R3 & 0x10  ; directory
    StrCmp $R4 0 sr_plain
      StrCmp $R5 0 sr_link_file
      RMDir "$R0\$R2"
      Goto sr_next
      sr_link_file:
      Delete "$R0\$R2"
      Goto sr_next
    sr_plain:
    StrCmp $R5 0 sr_file
      Push "$R0\$R2"
      Call ${un}SafeRmDir
      Goto sr_next
    sr_file:
      SetFileAttributes "$R0\$R2" NORMAL
      Delete "$R0\$R2"
    sr_next:
    FindNext $R1 $R2
    Goto sr_loop
  sr_end:
  FindClose $R1
  RMDir "$R0"
  sr_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!macroend
