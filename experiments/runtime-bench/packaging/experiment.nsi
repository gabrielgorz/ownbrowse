Unicode true
Name "Ownbrowse Runtime Bench Experiment"
OutFile "${PACKAGE_OUT}"
InstallDir "$LOCALAPPDATA\OwnbrowseRuntimeBenchExperiment"
RequestExecutionLevel user
ShowInstDetails show

Section "Install"
  SetOutPath "$INSTDIR"
  File /oname=ownbrowse-runtime-bench.exe "${BENCH_BINARY}"
  File "README.md"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  Delete "$INSTDIR\ownbrowse-runtime-bench.exe"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
