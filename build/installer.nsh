; Included by electron-builder into the NSIS installer (the default `build/installer.nsh`).
;
; The app registers the `apexcrm-dialer://` deep link itself, at start (`registerProtocol` in src/main/main.ts),
; so the uninstaller does not know about it. Left in the registry, the link makes the browser ask
; "Open ApexCRM Dialer?" for an app that is no longer there, and the web never offers the installers.
; An update runs this uninstaller too: the app registers the link again at its next start.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\apexcrm-dialer"
  ${endIf}
!macroend
