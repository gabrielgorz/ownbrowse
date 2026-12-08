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
bash experiments/rust-cef/packaging/verify-release.sh "$VERSION" packages staged-ui
wanted=$(cd packages && { cat SHA256SUMS.txt; sha256sum SHA256SUMS.txt; } |
  jq -Rn '[inputs | capture("^(?<value>[0-9a-f]{64})  (?<key>[^/ ]+)$") | .value = ("sha256:" + .value)] | from_entries')

if ! id=$(gh release view "$TAG" --json databaseId --jq .databaseId); then
  gh release create "$TAG" --draft --verify-tag --target "$RELEASE_COMMIT" --title "$TAG" --generate-notes
  id=$(gh release view "$TAG" --json databaseId --jq .databaseId)
fi
[[ "$id" =~ ^[0-9]+$ ]]
refresh() {
  release=$(gh api "repos/$GITHUB_REPOSITORY/releases/$id")
  jq -e --arg tag "$TAG" --argjson wanted "$wanted" '
    .tag_name == $tag and .prerelease == false and
    (.draft | type == "boolean") and
    (.assets | type == "array") and
    (.assets | map(.name) | length == (unique | length)) and
    all(.assets[]; .name as $name | $wanted | has($name))' <<<"$release" >/dev/null
  if [[ $(jq -r .draft <<<"$release") == true ]]; then
    local target
    target=$(jq -er '.target_commitish | select(type == "string" and length > 0)' <<<"$release")
    if [[ "$target" != "$RELEASE_COMMIT" ]]; then
      # An older draft can name a branch. Resolve it before changing any asset.
      target=$(jq -rn --arg ref "$target" '$ref | @uri')
      test "$(gh api "repos/$GITHUB_REPOSITORY/commits/$target" --jq .sha)" = "$RELEASE_COMMIT"
    fi
  fi
}
complete() {
  jq -e --argjson wanted "$wanted" '
    (.assets | length) == ($wanted | length) and
    all(.assets[]; .state == "uploaded" and .digest == $wanted[.name])' <<<"$release" >/dev/null
}
refresh
if [[ $(jq -r .draft <<<"$release") == false ]]; then
  complete
  exit 0
fi

for file in packages/*; do
  name=$(basename "$file")
  refresh
  if jq -e --arg name "$name" --argjson wanted "$wanted" '
    any(.assets[]; .name == $name and .state == "uploaded" and .digest == $wanted[$name])' <<<"$release" >/dev/null; then
    continue
  fi
  test "$(jq -r .draft <<<"$release")" = true
  if jq -e --arg name "$name" 'any(.assets[]; .name == $name)' <<<"$release" >/dev/null; then
    check_tag
    gh release upload "$TAG" "$file" --clobber
  else
    gh release upload "$TAG" "$file"
  fi
done

check_tag
refresh
complete
if [[ $(jq -r .draft <<<"$release") == true ]]; then
  gh release edit "$TAG" --draft=false --latest
fi
