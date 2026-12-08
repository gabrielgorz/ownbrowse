"""Package the staged production CEF runtime. All outputs are selected by the v0.2.22 installer contract."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
repo = here.parents[2]
platform, stage, out = sys.argv[1:]
stage, out = Path(stage).resolve(strict=True), Path(out).resolve()
updates = here.parent / "updates"
version = json.loads((repo / "package.json").read_text())["version"]
out.mkdir(parents=True, exist_ok=True)
resources = stage / "Ownbrowse.app/Contents/Resources" if platform == "macos-arm64" else stage
if json.loads((resources / "toolchain/experiments/rust-cef/updates/channel.json").read_text()) != "stable":
    sys.exit("Expected a staged production CEF application")
payload = {
    "macos-arm64": ["Ownbrowse.app/Contents/MacOS/Ownbrowse",
        "Ownbrowse.app/Contents/Frameworks/Chromium Embedded Framework.framework/Chromium Embedded Framework"],
    "windows-x64": ["Ownbrowse.exe", "Ownbrowse.dll", "libcef.dll"],
    "linux-x64": ["ownbrowse", "libcef.so"],
}
for filename in payload[platform]:
    if not (stage / filename).is_file():
        sys.exit(f"Missing CEF runtime file: {filename}")
for filename in ("toolchain/node" + (".exe" if platform == "windows-x64" else ""), "toolchain/Node-LICENSE.txt",
                 "terminal-ui/xterm.js", "terminal-ui/addon-fit.js", "terminal-ui/screen-bridge.js",
                 "examples/plugins/clock-panel/plugin.json", "examples/plugins/web-shortcuts/plugin.json",
                 "examples/plugins/theme-graphite/plugin.json"):
    if not (resources / filename).is_file():
        sys.exit(f"Missing production resource: {filename}")


def appimage_tool(work, override, name, url, digest):
    path = Path(os.environ[override]).resolve(strict=True) if os.environ.get(override) else work / name
    if not path.exists():
        subprocess.run(["curl", "-fLSs", "--retry", "3", "-o", str(path), url], check=True)
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != digest:
            sys.exit(f"Unexpected SHA-256 for {name}")
    return path

with tempfile.TemporaryDirectory(dir=out, prefix=".cef-package-") as tmp:
    work = Path(tmp)
    env = dict(os.environ, OWNBROWSE_RELEASE_CHANNEL="stable")
    artifacts = work / "installers"
    artifacts.mkdir()
    if platform == "windows-x64":
        # Use the original NSIS app ID, upgrade and uninstall protocol with the staged Rust payload.
        (stage / "resources").mkdir(exist_ok=True)  # electron-builder copies its NSIS elevation helper here.
        subprocess.run(["node", str(repo / "node_modules/electron-builder/cli.js"), "--win", "nsis", "--x64",
                        "--prepackaged", str(stage), "--publish", "never", f"-c.directories.output={artifacts}"],
                       cwd=repo, env=env, check=True)
    elif platform in {"linux-x64", "macos-arm64"}:
        if platform == "linux-x64":
            tool = appimage_tool(work, "APPIMAGETOOL", "appimagetool",
                "https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage",
                "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0")
            tool.chmod(tool.stat().st_mode | 0o100)
            runtime = appimage_tool(work, "APPIMAGE_RUNTIME", "appimage-runtime",
                "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64",
                "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46")
            env.update(APPIMAGETOOL=str(tool), APPIMAGE_RUNTIME=str(runtime))
        subprocess.run(["bash", here / "package-unix.sh", platform, stage, artifacts], env=env, check=True)
    else:
        sys.exit("Unsupported installer platform")
    subprocess.run(["node", updates / "generate.cjs", artifacts, platform, version, "stable"], check=True)
    subprocess.run(["node", updates / "release-assets.cjs", artifacts, version, platform], check=True)
    for line in (artifacts / "SHA256SUMS.txt").read_text().splitlines():
        name = line.split("  ", 1)[1]
        os.replace(artifacts / name, out / name)
    os.replace(artifacts / "SHA256SUMS.txt", out / "SHA256SUMS.txt")
