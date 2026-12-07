#!/usr/bin/env bash
set -euo pipefail

# Chromium's close() interposer uses RTLD_NEXT. Load CEF before libc,
# but never add CEF to Cargo build scripts or other non-CEF executables.
for arg in "$@"; do
  case "$arg" in
    -lcef|-Wl,-lcef|*/libcef.so)
      exec cc "-L${CEF_PATH:?CEF SDK directory required}" \
        -Wl,--push-state,--no-as-needed,-lcef,--pop-state "$@"
      ;;
  esac
done
exec cc "$@"
