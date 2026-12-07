"""Stage only the experimental host, its static UI, and CEF runtime files."""
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

here = Path(__file__).resolve().parent
name = "ownbrowse-cef"
bundle_id = "dev.ownbrowse.experimental.rust-cef"
platform, sdk, binaries, ui, stage, notices = sys.argv[1:]
sdk, binaries, ui, stage, notices = map(Path, (sdk, binaries, ui, stage, notices))
if platform not in {"macosarm64", "windows64", "linux64"}:
    sys.exit(f"Unsupported SDK platform: {platform}")
stage.mkdir()
# Keep native resources with their runtime, independent of the launch directory.
if platform == "macosarm64":
    def app_bundle(path, executable, target, identifier):
        if subprocess.check_output(["lipo", "-archs", str(target)], text=True).strip() != "arm64":
            sys.exit(f"Expected arm64: {target}")
        contents = path / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        shutil.copy2(target, contents / "MacOS" / executable)
        info = dict(CFBundleExecutable=executable, CFBundleIdentifier=identifier,
                    CFBundleName=executable, CFBundlePackageType="APPL",
                    CFBundleVersion="1", LSMinimumSystemVersion="13.0")
        if identifier != bundle_id:
            info["LSUIElement"] = True
        with (contents / "Info.plist").open("wb") as out:
            plistlib.dump(info, out)
        return contents

    app = stage / f"{name}.app"
    contents = app_bundle(app, name, binaries / name, bundle_id)
    resources = contents / "Resources"
    framework_name = "Chromium Embedded Framework"
    frameworks = contents / "Frameworks"
    framework = frameworks / f"{framework_name}.framework"
    target = framework / "Versions" / "A"
    target.parent.mkdir(parents=True)
    shutil.copytree(sdk / framework.name, target, symlinks=True)
    (target.parent / "Current").symlink_to("A")
    for entry in (framework_name, "Libraries", "Resources"):
        (framework / entry).symlink_to(Path("Versions/Current") / entry)
    # The official flat SDK has no bundle resource seal after repackaging.
    for library in (target / "Libraries").glob("*.dylib"):
        subprocess.run(["codesign", "--force", "--sign", "-", str(library)], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", str(framework)], check=True)
    for role in ("", "Alerts", "GPU", "Plugin", "Renderer"):
        helper = f"{name} Helper" + (f" ({role})" if role else "")
        helper_app = frameworks / f"{helper}.app"
        app_bundle(helper_app, helper, binaries / f"{name}-helper",
                   bundle_id + ".helper" + (f".{role.lower()}" if role else ""))
        subprocess.run(["codesign", "--force", "--sign", "-", str(helper_app)], check=True)
else:
    resources = stage
    runtime_suffixes = {".dll", ".so", ".pak", ".bin", ".dat", ".json"}
    for item in sdk.iterdir():
        if item.is_file() and item.suffix in runtime_suffixes and item.name != "archive.json":
            shutil.copy2(item, stage / item.name)
    shutil.copytree(sdk / "locales", stage / "locales")
    library = "libcef.dll" if platform == "windows64" else "libcef.so"
    for required in (library, "icudtl.dat", "resources.pak", "locales/en-US.pak"):
        if not (stage / required).is_file():
            sys.exit(f"Missing runtime file: {required}")
    if platform == "windows64":
        shutil.copy2(sdk / "bootstrap.exe", stage / f"{name}.exe")
        shutil.copy2(binaries / "ownbrowse_cef.dll", stage / f"{name}.dll")
    else:
        shutil.copy2(binaries / name, stage / name)

(resources / "ui").mkdir(parents=True)
shutil.copy2(here.parents[2] / "LICENSE", resources / "Ownbrowse-LICENSE.txt")
shutil.copy2(here.parent / "NOTICE", resources / "NOTICE")
shutil.copy2(here / "cef-rs-LICENSE-MIT.txt", resources)
shutil.copy2(notices / "LICENSE.txt", resources / "CEF-LICENSE.txt")
shutil.copy2(notices / "CREDITS.html", resources / "CEF-CREDITS.html")
shutil.copy2(sdk / "archive.json", resources / "CEF-archive.json")
for asset in ("index.html", "style.css", "shell.js"):
    shutil.copy2(ui / asset, resources / "ui" / asset)
tools = resources / "toolchain"
bridge = tools / "experiments" / "rust-cef" / "agents"
bridge.mkdir(parents=True)
shutil.copy2(here.parent / "agents" / "bridge.cjs", bridge)
agent_core = tools / "src" / "main"
agent_core.mkdir(parents=True)
for source in ("agenthost.js", "agent.js", "terminals.js", "seals.js", "i18n.js"):
    shutil.copy2(here.parents[2] / "src" / "main" / source, agent_core)
if platform == "macosarm64":
    subprocess.run(["codesign", "--force", "--sign", "-", str(app)], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
