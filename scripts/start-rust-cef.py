"""Build and run Ownbrowse with a pinned CEF SDK."""
import os
import json
import platform
from pathlib import Path
import subprocess
import sys
import tempfile


def main(args=()):
    if list(args) not in ([], ["--package"], ["--installer"]):
        sys.exit("Usage: start-rust-cef.py [--package | --installer]")
    mode = args[0] if args else "run"
    system = platform.system()
    machine = platform.machine().lower()
    if system == "Darwin" and machine == "arm64":
        sdk_platform, target = "macosarm64", "aarch64-apple-darwin"
        outputs = ["--bin", "ownbrowse-cef", "--bin", "ownbrowse-cef-helper"]
        executable = "Ownbrowse.app/Contents/MacOS/Ownbrowse"
        package_target = "macos-arm64"
    elif system == "Windows" and machine in {"amd64", "x86_64"}:
        sdk_platform, target = "windows64", "x86_64-pc-windows-msvc"
        outputs = ["--lib"]
        executable = "Ownbrowse.exe"
        package_target = "windows-x64"
    elif system == "Linux" and machine == "x86_64":
        sdk_platform, target = "linux64", "x86_64-unknown-linux-gnu"
        outputs = ["--bin", "ownbrowse-cef"]
        executable = "ownbrowse"
        package_target = "linux-x64"
    else:
        sys.exit(f"Unsupported Ownbrowse CEF platform: {system} {machine}")

    if sys.version_info < (3, 12):
        sys.exit("Ownbrowse CEF requires Python 3.12 or newer.")

    env = dict(os.environ, OWNBROWSE_RELEASE_CHANNEL="stable", OWNBROWSE_PACKAGE_NODE="1")
    if sdk_platform == "windows64":
        tools = os.environ.get("VCToolsInstallDir")
        linker = Path(tools or ".") / "bin/Hostx64/x64/link.exe"
        if not tools or not linker.is_file():
            sys.exit("Run from an x64 Native Tools Command Prompt for Visual Studio "
                     "with MSVC and the Windows SDK installed.")
        env["CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER"] = str(linker)
    elif sdk_platform == "linux64":
        env.pop("CARGO_ENCODED_RUSTFLAGS", None)
        env["RUSTFLAGS"] = "-C link-arg=-Wl,-rpath,$ORIGIN"

    root = Path(__file__).resolve().parents[1] / "experiments/rust-cef"
    packaging = root / "packaging"
    if sdk_platform == "linux64":
        env["CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER"] = str(packaging / "link-linux.sh")
    local_sdk = env.get("CEF_PATH")
    local_notices = env.get("CEF_NOTICES")
    if local_notices and not local_sdk:
        sys.exit("CEF_NOTICES requires a trusted local SDK in CEF_PATH.")

    cache = root / "target"
    build = Path(env.get("CARGO_TARGET_DIR") or cache).resolve()
    sdk = Path(local_sdk).resolve() if local_sdk else cache / f"cef-sdk-{sdk_platform}"
    notices = Path(local_notices).resolve() if local_notices else sdk
    if local_sdk and not (sdk / "archive.json").is_file():
        sys.exit("CEF_PATH must point to an existing trusted, flattened CEF SDK "
                 "with pinned archive.json metadata.")
    subprocess.run([sys.executable, packaging / "cef-sdk.py", sdk_platform, sdk],
                   check=True)
    if not all((notices / name).is_file() for name in ("LICENSE.txt", "CREDITS.html")):
        sys.exit("Set CEF_NOTICES to the trusted SDK directory with LICENSE.txt and CREDITS.html.")

    env.update(CEF_PATH=str(sdk), CARGO_TARGET_DIR=str(build))
    subprocess.run(["cargo", "build", "--locked", "--release", "--target", target, "--features", "native-vault", *outputs],
                   cwd=root, env=env, check=True)
    out = root.parents[1] / "dist"
    if mode != "run":
        out.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ownbrowse-rust-cef-", dir=out if mode != "run" else None) as temp:
        work = Path(temp).resolve()
        stage = work / "stage"
        subprocess.run([sys.executable, packaging / "stage.py", sdk_platform, sdk,
                        build / target / "release", root / "ui", stage, notices], env=env, check=True)
        if mode == "--installer":
            subprocess.run([sys.executable, packaging / "stable.py", package_target, stage, out], env=env, check=True)
            return 0
        if mode == "--package":
            version = json.loads((root.parents[1] / "package.json").read_text())["version"]
            destination = out / f"Ownbrowse-{version}-{package_target}"
            previous = work / "previous"
            if destination.exists():
                destination.rename(previous)
            try:
                stage.rename(destination)
            except OSError:
                if previous.exists(): previous.rename(destination)
                raise
            print(destination)
            return 0

        env.pop("OWNBROWSE_CEF_UI_DIR", None)
        env.update(TMPDIR=str(work), TMP=str(work), TEMP=str(work))
        status = subprocess.run([str(stage / executable)], cwd=stage, env=env).returncode
        return 128 - status if status < 0 else status


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode if error.returncode > 0 else 128 - error.returncode)
    except OSError as error:
        sys.exit(f"Cannot start Ownbrowse CEF: {error}")
    except KeyboardInterrupt:
        sys.exit(130)
