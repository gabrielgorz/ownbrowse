"""Fetch and flatten the pinned CEF SDK once, using the cef-rs CEF_PATH layout."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

version = "156.0.31+ge603d97+chromium-156.0.8078.100"
pins = {
    "macosarm64": ("minimal", "7d1d513c779db3829f69a35567f3fd8e641ed5a9"),
    "windows64": ("minimal", "d179fb251141d6c30992a1775db80a6a879852ba"),
    "linux64": ("minimal", "0adb813face4ca098f17210fe471b172c2bc1950"),
}

platform, destination = sys.argv[1:]
destination = Path(destination).resolve()
kind, checksum = pins[platform]
base = f"cef_binary_{version}_{platform}"
name = f"{base}_{kind}.tar.bz2"
allowed = {name: checksum}
if platform == "macosarm64":
    allowed[f"{base}.tar.bz2"] = "3e6b33a30672188f09539383715a1df76b742571"

if destination.exists():
    metadata = json.loads((destination / "archive.json").read_text())
    if metadata["name"] not in allowed or allowed[metadata["name"]] != metadata["sha1"]:
        sys.exit(f"Not a pinned CEF {version} SDK: {destination}")
else:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        work = Path(temp)
        archive = work / name
        subprocess.run([
            "curl", "-fLSs", "--retry", "3", "-o", str(archive),
            "https://cef-builds.spotifycdn.com/" + name.replace("+", "%2B"),
        ], check=True)
        with archive.open("rb") as stream:
            if hashlib.file_digest(stream, "sha1").hexdigest() != checksum:
                sys.exit(f"CEF archive checksum mismatch: {name}")
        with tarfile.open(archive, "r:bz2") as package:
            package.extractall(work, filter="data")
        source = work / name.removesuffix(".tar.bz2")
        flat = source / "Release"
        if platform != "macosarm64":
            for asset in (source / "Resources").iterdir():
                asset.rename(flat / asset.name)
        for asset in ("cmake", "include", "libcef_dll", "CMakeLists.txt", "LICENSE.txt", "CREDITS.html"):
            item = source / asset
            item.rename(flat / item.name)
        (flat / "archive.json").write_text(json.dumps({"type": kind, "name": name, "sha1": checksum}))
        flat.rename(destination)
