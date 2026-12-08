#!/usr/bin/env bash
set -euo pipefail
test "$TAG" = "v$VERSION"
test "$GITHUB_REF" = "refs/tags/$TAG"
check_tag() {
  git fetch --depth=1 origin "refs/tags/$TAG"
  test "$(git rev-parse 'FETCH_HEAD^{commit}')" = "$RELEASE_COMMIT"
  test "$(git rev-parse HEAD)" = "$RELEASE_COMMIT"
}
check_tag
node experiments/rust-cef/updates/release-assets.cjs packages "$VERSION"
(
  cd packages
  sha256sum --check SHA256SUMS.txt
  test "$(find . -type f | wc -l)" -eq 9
)
# Only the completed, verified draft becomes visible as latest.
if ! gh release view "$TAG" --json tagName >/dev/null; then
  gh release create "$TAG" --draft --verify-tag --title "$TAG" --generate-notes
fi
metadata=$(gh release view "$TAG" --json assets,isDraft)
for path in packages/*; do
  name=$(basename "$path")
  if ! jq -e --arg n "$name" '.assets | any(.name == $n)' <<<"$metadata" >/dev/null; then
    test "$(jq -r .isDraft <<<"$metadata")" = true
    gh release upload "$TAG" "$path"
  fi
done
# Re-read the release so a partial retry or an unrelated asset cannot be published.
release_id=$(gh release view "$TAG" --json databaseId --jq .databaseId)
assets=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id/assets?per_page=100")
test "$(jq length <<<"$assets")" -eq 9
for path in packages/*; do
  digest=$(sha256sum "$path" | cut -d' ' -f1)
  jq -e --arg n "$(basename "$path")" --arg d "sha256:$digest" 'any(.[]; .name == $n and .digest == $d)' <<<"$assets" >/dev/null
done
check_tag
if test "$(jq -r .isDraft <<<"$metadata")" = true; then gh release edit "$TAG" --draft=false --latest; fi
