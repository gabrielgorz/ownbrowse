"""Locate the executable in a staged or installed macOS bundle."""
import plistlib


def app_executable(app):
    with (app / "Contents/Info.plist").open("rb") as info:
        return app / "Contents/MacOS" / plistlib.load(info)["CFBundleExecutable"]
