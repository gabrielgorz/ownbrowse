#!/usr/bin/env bash
set -euo pipefail

# Chromium's close() interposer uses RTLD_NEXT. Load CEF before libc.
exec cc "-L${CEF_PATH:?CEF SDK directory required}" \
  -Wl,--push-state,--no-as-needed,-lcef,--pop-state "$@"
