#!/usr/bin/env bash
# Assemble and verify the same release directory on a candidate branch or exact tag.
set -euo pipefail
version=${1:?version required}
assets=$(cd "${2:?asset directory required}" && pwd)
ui=${3:?staged UI directory required}
here=$(cd "$(dirname "$0")/../updates" && pwd)
node "$here/release-assets.cjs" "$assets" "$version"
expected=9
hosts="$here/compatible-ui-hosts/$version.json"
if [[ -f "$hosts" ]]; then
  tool="$here/cef-ui-pack.cjs"
  staging=$(mktemp -d)
  trap 'rm -r "$staging"' EXIT
  node "$tool" pack "$version" "$ui" "$staging" "$hosts"
  checks=$(node "$tool" verify "$version" "$staging")
  for name in "cef-ui-$version.json" cef-ui-manifest.json; do
    install -m 0644 "$staging/$name" "$assets/$name"
  done
  actual=$(cd "$assets" && sha256sum "cef-ui-$version.json" cef-ui-manifest.json)
  diff -u <(sort <<<"$checks") <(sort <<<"$actual")
  printf '%s\n' "$actual" >> "$assets/SHA256SUMS.txt"
  expected=11
fi
(
  cd "$assets"
  test "$(find . -mindepth 1 -maxdepth 1 | wc -l)" -eq "$expected"
  sha256sum -c SHA256SUMS.txt
)
