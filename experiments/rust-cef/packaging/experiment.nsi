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
  WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\Ownbrowse Rust CEF Experiment\Ownbrowse Rust CEF Experiment.lnk"
  RMDir "$SMPROGRAMS\Ownbrowse Rust CEF Experiment"
  RMDir /r "$INSTDIR\ownbrowse-rust-cef-payload"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
