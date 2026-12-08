Unicode true
Name "Ownbrowse Rust CEF Experiment"
OutFile "${PACKAGE_OUT}"
InstallDir "$LOCALAPPDATA\OwnbrowseRustCefExperiment"
RequestExecutionLevel user

Section "Install"
  SetOutPath "$INSTDIR\ownbrowse-rust-cef-payload"
  File /r "${STAGE}\*"
  CreateDirectory "$SMPROGRAMS\Ownbrowse Rust CEF Experiment"
  CreateShortCut "$SMPROGRAMS\Ownbrowse Rust CEF Experiment\Ownbrowse Rust CEF Experiment.lnk" "$INSTDIR\ownbrowse-rust-cef-payload\ownbrowse-cef.exe"
  WriteRegStr HKCU "Software\Classes\OwnbrowseCEF.Web" "" "Ownbrowse CEF web address"
  WriteRegStr HKCU "Software\Classes\OwnbrowseCEF.Web" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\OwnbrowseCEF.Web\shell\open\command" "" '"$INSTDIR\ownbrowse-rust-cef-payload\ownbrowse-cef.exe" "%1"'
  WriteRegStr HKCU "Software\OwnbrowseCEF\Capabilities" "ApplicationName" "Ownbrowse Rust CEF"
  WriteRegStr HKCU "Software\OwnbrowseCEF\Capabilities" "ApplicationDescription" "Ownbrowse web browser"
  WriteRegStr HKCU "Software\OwnbrowseCEF\Capabilities\URLAssociations" "http" "OwnbrowseCEF.Web"
  WriteRegStr HKCU "Software\OwnbrowseCEF\Capabilities\URLAssociations" "https" "OwnbrowseCEF.Web"
  WriteRegStr HKCU "Software\RegisteredApplications" "Ownbrowse Rust CEF" "Software\OwnbrowseCEF\Capabilities"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Ownbrowse Rust CEF"
  DeleteRegKey HKCU "Software\OwnbrowseCEF\Capabilities"
  DeleteRegKey HKCU "Software\Classes\OwnbrowseCEF.Web"
  Delete "$SMPROGRAMS\Ownbrowse Rust CEF Experiment\Ownbrowse Rust CEF Experiment.lnk"
  RMDir "$SMPROGRAMS\Ownbrowse Rust CEF Experiment"
  RMDir /r "$INSTDIR\ownbrowse-rust-cef-payload"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
