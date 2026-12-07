#!/usr/bin/env bash
set -euo pipefail

platform=${1:?platform required}
binary=${2:?binary required}
out=${3:?output directory required}
source_dir=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
name=ownbrowse-runtime-bench
mkdir -p "$out"
artifact="$out/$name-experiment-$platform"
cp "$source_dir/README.md" "$out/README.md"

case "$platform" in
  macos-arm64)
    test "$(lipo -archs "$binary")" = arm64
    mkdir "$work/dmg"
    install -m 755 "$binary" "$work/dmg/$name"
    cp "$out/README.md" "$work/dmg/"
    hdiutil create -srcfolder "$work/dmg" -volname 'Ownbrowse Runtime Bench Experiment' -format UDZO "$artifact.dmg"
    hdiutil verify "$artifact.dmg"
    ;;
  linux-x64)
    test "$(dpkg --print-architecture)" = amd64
    deb="$work/deb"
    install -D -m 755 "$binary" "$deb/usr/bin/$name"
    install -D -m 644 "$out/README.md" "$deb/usr/share/doc/$name-experiment/README.md"
    mkdir "$deb/DEBIAN"
    cat > "$deb/DEBIAN/control" <<CONTROL
Package: ownbrowse-runtime-bench-experiment
Version: 0.0.0~experiment
Architecture: amd64
Maintainer: Ownbrowse contributors
Depends: libc6 (>= 2.35), libgcc-s1
Description: Ownbrowse runtime benchmark experiment (CLI only)
CONTROL
    dpkg-deb --root-owner-group --build "$deb" "$artifact.deb"
    dpkg-deb --contents "$artifact.deb"
    app="$work/$name.AppDir"
    install -D -m 755 "$binary" "$app/usr/bin/$name"
    install -D -m 644 "$out/README.md" "$app/usr/share/doc/$name-experiment/README.md"
    ln -s "usr/bin/$name" "$app/AppRun"
    cp "$source_dir/$name.desktop" "$source_dir/$name.svg" "$app/"
    ARCH=x86_64 "${APPIMAGETOOL:?required}" --appimage-extract-and-run --runtime-file "${APPIMAGE_RUNTIME:?required}" --no-appstream "$app" "$artifact.AppImage"
    chmod +x "$artifact.AppImage"
    (
      artifact=$(cd "$out" && pwd)/$(basename "$artifact.AppImage")
      cd "$work"
      "$artifact" --appimage-extract "usr/bin/$name" >/dev/null
      cmp "$binary" "squashfs-root/usr/bin/$name"
    )
    ;;
  *)
    echo "Unsupported platform: $platform" >&2
    exit 1
    ;;
esac
