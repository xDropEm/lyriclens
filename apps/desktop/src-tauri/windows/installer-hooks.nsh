; LyricLens NSIS hooks (tauri.conf.json → bundle.windows.nsis.installerHooks).
; The Tauri uninstaller already asks to close a running LyricLens before removing files.

!macro NSIS_HOOK_PREUNINSTALL
  ; "Start with Windows" (tauri-plugin-autostart) writes a per-user Run entry named
  ; "LyricLens". Remove it so Windows does not try to start a deleted exe at sign-in.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "LyricLens"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "LyricLens"
!macroend
