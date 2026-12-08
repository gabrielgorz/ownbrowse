"""Stage the Rust host, bundled tools, UI, and CEF runtime for the selected channel."""
from pathlib import Path
import json
import os
import plistlib
import shutil
import subprocess
import sys

here = Path(__file__).resolve().parent
channel = os.environ.get("OWNBROWSE_RELEASE_CHANNEL", "experimental")
if channel not in {"experimental", "stable"}:
    sys.exit("Invalid CEF package channel")
stable = channel == "stable"
version = json.loads((here.parents[2] / "package.json").read_text())["version"]
name = "ownbrowse-cef"
bundle_id = "dev.ownbrowse.app" if stable else "dev.ownbrowse.experimental.rust-cef"
platform, sdk, binaries, ui, stage, notices = sys.argv[1:]
sdk, binaries, ui, stage, notices = map(Path, (sdk, binaries, ui, stage, notices))
if platform not in {"macosarm64", "windows64", "linux64"}:
    sys.exit(f"Unsupported SDK platform: {platform}")
product = ("Ownbrowse" if platform != "linux64" else "ownbrowse") if stable else name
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
                    CFBundleVersion=version if stable else "1", LSMinimumSystemVersion="13.0")
        if stable:
            info.update(CFBundleShortVersionString=version, CFBundleDisplayName=executable)
            if identifier == bundle_id:
                info.update(CFBundleIconFile="Ownbrowse.icns", LSApplicationCategoryType="public.app-category.productivity")
        if identifier == bundle_id:
            info.update(CFBundleURLTypes=[dict(CFBundleURLName="Web URL", CFBundleTypeRole="Viewer",
                                               CFBundleURLSchemes=["http", "https"])],
                        NSCameraUsageDescription="Sites you allow can use the camera.",
                        NSMicrophoneUsageDescription="Sites you allow can use the microphone.")
        else:
            info["LSUIElement"] = True
        with (contents / "Info.plist").open("wb") as out:
            plistlib.dump(info, out)
        return contents

    app = stage / f"{product}.app"
    contents = app_bundle(app, product, binaries / name, bundle_id)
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
        helper = f"{product} Helper" + (f" ({role})" if role else "")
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
        shutil.copy2(sdk / "bootstrap.exe", stage / f"{product}.exe")
        shutil.copy2(binaries / "ownbrowse_cef.dll", stage / f"{product}.dll")
    else:
        shutil.copy2(binaries / name, stage / product)

(resources / "ui").mkdir(parents=True)
shutil.copy2(here.parents[2] / "LICENSE", resources / "Ownbrowse-LICENSE.txt")
shutil.copy2(here.parent / "NOTICE", resources / "NOTICE")
shutil.copy2(here / "cef-rs-LICENSE-MIT.txt", resources)
shutil.copy2(notices / "LICENSE.txt", resources / "CEF-LICENSE.txt")
shutil.copy2(notices / "CREDITS.html", resources / "CEF-CREDITS.html")
shutil.copy2(sdk / "archive.json", resources / "CEF-archive.json")
for asset in ("index.html", "style.css", "shell.js", "customization.js"):
    shutil.copy2(ui / asset, resources / "ui" / asset)
if stable:
    index = resources / "ui/index.html"
    page = index.read_text(encoding="utf-8").replace("Ownbrowse Runtime Lab</title>", "Ownbrowse</title>")
    index.write_text(page.replace("<small data-tr>CEF Lab</small>", f"<small>{version}</small>"), encoding="utf-8")
# Serve the same xterm renderer as the product, under its own offline origin.
terminal_ui = resources / "terminal-ui"
terminal_ui.mkdir()
original = here.parents[2] / "src" / "terminal"
modules = here.parents[2] / "node_modules" / "@xterm"
html = (original / "terminal.html").read_text(encoding="utf-8")
for package, source in (("xterm", "css/xterm.css"), ("xterm", "lib/xterm.js"), ("addon-fit", "lib/addon-fit.js")):
    shutil.copy2(modules / package / source, terminal_ui)
    html = html.replace(f"../../node_modules/@xterm/{package}/{source}", Path(source).name)
for package in ("xterm", "addon-fit"):
    shutil.copy2(modules / package / "LICENSE", resources / f"{package}-LICENSE.txt")
html = html.replace('<script src="terminal.js">', '<script src="screen-bridge.js"></script><script src="terminal.js">')
(terminal_ui / "terminal.html").write_text(html, encoding="utf-8")
shutil.copy2(original / "terminal.js", terminal_ui)
shutil.copy2(here.parent / "terminal" / "screen-bridge.js", terminal_ui)
examples = here.parents[2] / "examples" / "plugins"
for plugin in ("clock-panel", "theme-graphite", "web-shortcuts"):
    shutil.copytree(examples / plugin, resources / "examples" / "plugins" / plugin)
tools = resources / "toolchain"
bridge = tools / "experiments" / "rust-cef" / "agents"
bridge.mkdir(parents=True)
terminal_tools = bridge.parent / "terminal"
terminal_tools.mkdir()
shutil.copy2(here.parent / "terminal" / "catalog.cjs", terminal_tools)
if os.environ.get("OWNBROWSE_PACKAGE_NODE") == "1":
    node = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip())
    expected = {"macosarm64": "darwin-arm64", "linux64": "linux-x64", "windows64": "win32-x64"}[platform]
    actual = subprocess.check_output([node, "-p", "process.platform + '-' + process.arch"], text=True).strip()
    if actual != expected:
        sys.exit(f"Cannot package {actual} Node for {expected}")
    notice = next((p for p in (node.parent / "LICENSE", node.parent.parent / "LICENSE")
                   if p.is_file() and "Node.js" in p.read_text(encoding="utf-8")), None)
    if not notice:
        sys.exit("Node distribution LICENSE missing")
    helper = tools / ("node.exe" if platform == "windows64" else "node")
    shutil.copy2(node, helper)
    shutil.copy2(notice, tools / "Node-LICENSE.txt")
    if platform == "macosarm64":
        subprocess.run(["codesign", "--force", "--sign", "-", str(helper)], check=True)
shutil.copy2(here.parent / "agents" / "bridge.cjs", bridge)
factory = bridge.parent / "src" / "customize"
factory.mkdir(parents=True)
for name in ("index.html", "shell.js", "style.css", "interface.json"):
    shutil.copy2(here.parent / "src" / "customize" / name, factory)
updates = tools / "experiments" / "rust-cef" / "updates"
updates.mkdir(parents=True)
for source in ("cli.cjs", "source.cjs", "rules.cjs", "packages.cjs", "install-file.cjs", "cef-ui-pack.cjs"):
    shutil.copy2(here.parent / "updates" / source, updates)
agent_core = tools / "src" / "main"
agent_core.mkdir(parents=True)
for source in ("agenthost.js", "agent.js", "terminals.js", "seals.js", "i18n.js"):
    shutil.copy2(here.parents[2] / "src" / "main" / source, agent_core)
(tools / "site").mkdir(exist_ok=True)
shutil.copy2(here.parents[2] / "site/downloads.js", tools / "site")
(updates / "channel.json").write_text(json.dumps(channel) + "\n", encoding="utf-8")
if platform == "macosarm64":
    if stable:
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            icons = Path(tmp) / "Ownbrowse.iconset"
            icons.mkdir()
            for size in (16, 32, 128, 256, 512):
                for scale in (1, 2):
                    icon = icons / f"icon_{size}x{size}{'@2x' if scale == 2 else ''}.png"
                    subprocess.run(["sips", "-z", str(size * scale), str(size * scale), str(here.parents[2] / "build/icon.png"),
                                    "--out", str(icon)], check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["iconutil", "-c", "icns", "-o", str(resources / "Ownbrowse.icns"), str(icons)], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", str(app)], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
