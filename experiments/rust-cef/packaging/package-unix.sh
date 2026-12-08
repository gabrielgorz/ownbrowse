#!/usr/bin/env bash
set -euo pipefail

platform=${1:?platform required}
stage=$(cd "${2:?staging directory required}" && pwd)
mkdir -p "${3:?output directory required}"
out=$(cd "$3" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
name=ownbrowse-cef
artifact="$out/ownbrowse-rust-cef-experiment-$platform"
deb_name=ownbrowse-cef-experiment
deb_version=0.0.0~experiment
label="Ownbrowse Rust CEF Experiment"
desktop="$here/ownbrowse-cef.desktop"
icon="$here/ownbrowse-cef.svg"
stable=false
case "${OWNBROWSE_RELEASE_CHANNEL:-experimental}" in
  stable)
    stable=true
    version=$(node -p 'require(process.argv[1]).version' "$here/../../../package.json")
    deb_name=ownbrowse
    deb_version=$version
    label=Ownbrowse
    icon="$here/../../../assets/icon.svg"
    case "$platform" in
      macos-arm64) name=Ownbrowse; artifact="$out/Ownbrowse-$version-mac-arm64" ;;
      linux-x64) name=ownbrowse; artifact="$out/Ownbrowse-$version-linux-amd64" ;;
    esac
    ;;
  experimental) ;;
  *) exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case "$platform" in
  macos-arm64)
    codesign --verify --deep --strict "$stage/$name.app"
    ln -s /Applications "$stage/Applications"
    hdiutil create -srcfolder "$stage" -volname "$label" -format UDZO "$artifact.dmg"
    hdiutil verify "$artifact.dmg"
    ;;
  linux-x64)
    test "$(dpkg --print-architecture)" = amd64
    readelf -h "$stage/$name" | grep -q 'Advanced Micro Devices X86-64'
    readelf -d "$stage/$name" | grep -F '[$ORIGIN]'
    first_needed=$(readelf -d "$stage/$name" | awk '/\(NEEDED\)/ && !seen++ {print $NF}')
    test "$first_needed" = '[libcef.so]'
    deb="$work/deb"
    mkdir -p "$deb/DEBIAN" "$deb/usr/bin" "$deb/opt" "$deb/usr/share/applications"
    cp -a "$stage" "$deb/opt/$name"
    ln -s "/opt/$name/$name" "$deb/usr/bin/$name"
    if $stable; then
      desktop="$work/ownbrowse.desktop"
      sed -e 's/^Name=.*/Name=Ownbrowse/' -e 's/^Exec=.*/Exec=ownbrowse %U/' -e 's/^Icon=.*/Icon=ownbrowse/' "$here/ownbrowse-cef.desktop" > "$desktop"
    fi
    install -m 644 "$desktop" "$deb/usr/share/applications/$name.desktop"
    install -D -m 644 "$icon" "$deb/usr/share/icons/hicolor/scalable/apps/$name.svg"
    cat > "$deb/DEBIAN/control" <<CONTROL
Package: $deb_name
Version: $deb_version
Architecture: amd64
Maintainer: Ownbrowse contributors
Depends: libc6 (>= 2.35), libgcc-s1, libstdc++6, libasound2, libatk1.0-0, libatk-bridge2.0-0, libatspi2.0-0, libcairo2, libcups2, libdbus-1-3, libdrm2, libgbm1, libglib2.0-0, libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2
Recommends: zenity
Description: $label web browser
CONTROL
    dpkg-deb -Zzstd -z3 --root-owner-group --build "$deb" "$artifact.deb"
    dpkg-deb -x "$artifact.deb" "$work/deb-check"
    diff -qr "$stage" "$work/deb-check/opt/$name"
    if [[ -n ${APPIMAGETOOL:-} ]]; then
      app="$work/AppDir"
      mkdir -p "$app/opt"
      cp -a "$stage" "$app/opt/$name"
      ln -s "opt/$name/$name" "$app/AppRun"
      cp "$desktop" "$app/$name.desktop"
      cp "$icon" "$app/$name.svg"
      image="$artifact.AppImage"
      if $stable; then image="$out/Ownbrowse-$version-linux-x86_64.AppImage"; fi
      ARCH=x86_64 "$APPIMAGETOOL" --appimage-extract-and-run --runtime-file "${APPIMAGE_RUNTIME:?required}" --no-appstream "$app" "$image"
      chmod +x "$image"
      (
        cd "$work"
        "$image" --appimage-extract >/dev/null
        diff -qr "$stage" "squashfs-root/opt/$name"
      )
    elif $stable; then
      echo "Stable Linux installers require the pinned AppImage tools" >&2; exit 1
    fi
    ;;
  *)
    echo "Unsupported platform: $platform" >&2
    exit 1
    ;;
esac
if ! $stable; then cp "$here/README.md" "$out/"; fi
