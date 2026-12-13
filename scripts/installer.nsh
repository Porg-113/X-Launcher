!macro customInit
  ; Automatic updates stay silent; first installs use the assisted NSIS UI.
  ${If} ${isUpdated}
    SetSilent silent
  ${EndIf}
!macroend

!macro customInstallMode
  ; Assisted NSIS builds can offer install modes. Always keep this per-user.
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInstall
  ; Keep each successful installer outside the install tree and updater cache.
  ; Its SHA-512 is checked again before recovery.
  CreateDirectory "$APPDATA\.minecraft-launcher\update-recovery\installers"
  ClearErrors
  CopyFiles /SILENT "$EXEPATH" "$APPDATA\.minecraft-launcher\update-recovery\installers\${VERSION}.exe"
  ${If} ${Errors}
    DetailPrint "Could not retain installer for recovery. The next update will report rollback unavailable."
    ClearErrors
  ${EndIf}
  ; The unchanged application GUID lets electron-builder uninstall the former
  ; X Client package during upgrades. Remove any orphaned legacy shortcuts
  ; left behind by older installer versions as a final migration step.
  Delete "$DESKTOP\X Client.lnk"
  Delete "$SMPROGRAMS\X Client.lnk"
  RMDir "$SMPROGRAMS\X Client"
  ; Open the small Rust preflight launcher. The Electron application is kept
  ; under a separate executable name so the update check always runs first.
  CreateShortCut "$DESKTOP\X Launcher.lnk" "$INSTDIR\X Launcher.exe" "" "$INSTDIR\X Launcher App.exe" 0 SW_SHOWNORMAL ""
  CreateShortCut "$SMPROGRAMS\X Launcher.lnk" "$INSTDIR\X Launcher.exe" "" "$INSTDIR\X Launcher App.exe" 0 SW_SHOWNORMAL ""
  StrCpy $launchLink "$INSTDIR\X Launcher.exe"
!macroend
