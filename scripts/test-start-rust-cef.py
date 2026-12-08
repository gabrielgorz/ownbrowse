"""Test launcher orchestration without building or running CEF."""
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

main = runpy.run_path(str(Path(__file__).with_name("start-rust-cef.py")))["main"]


class LauncherTest(unittest.TestCase):
    def test_native_launch_layouts(self):
        for system, machine, sdk, executable in (
            ("Darwin", "arm64", "macosarm64", "ownbrowse-cef.app/Contents/MacOS/ownbrowse-cef"),
            ("Windows", "AMD64", "windows64", "ownbrowse-cef.exe"),
            ("Linux", "x86_64", "linux64", "ownbrowse-cef"),
        ):
            with self.subTest(system=system), tempfile.TemporaryDirectory() as fixture:
                local = Path(fixture).resolve()
                for name in ("archive.json", "LICENSE.txt", "CREDITS.html",
                             "bin/Hostx64/x64/link.exe"):
                    file = local / name
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.touch()
                env = {"CEF_PATH": str(local), "VCToolsInstallDir": str(local),
                       "CARGO_TARGET_DIR": str(local / "cargo"), "OWNBROWSE_CEF_UI_DIR": "ignored",
                       "OWNBROWSE_CEF_SESSION": "synthetic", "OWNBROWSE_CEF_FAVORITES": "synthetic"}
                with (patch("platform.system", return_value=system),
                      patch("platform.machine", return_value=machine),
                      patch.dict(os.environ, env, clear=True),
                      patch("subprocess.run") as run):
                    run.return_value.returncode = 17
                    self.assertEqual(main(), 17)

                pin, build, stage, app = run.call_args_list
                self.assertEqual(pin.args[0][2:], [sdk, local])
                self.assertEqual(build.args[0][:5], ["cargo", "build", "--locked", "--release", "--target"])
                self.assertIn("native-vault", build.args[0])
                if system == "Linux":
                    self.assertEqual(build.kwargs["env"]["RUSTFLAGS"], "-C link-arg=-Wl,-rpath,$ORIGIN")
                    linker = Path(build.kwargs["env"]["CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER"])
                    self.assertEqual(linker.name, "link-linux.sh")
                if system == "Windows":
                    self.assertEqual(build.args[0][-1], "--lib")
                self.assertEqual(stage.args[0][2], sdk)
                self.assertTrue((local / "cargo") in stage.args[0][4].parents)
                launched_env = app.kwargs["env"]
                work = Path(launched_env["TMPDIR"])
                self.assertEqual(app.args[0], [str(work / "stage" / executable)])
                self.assertEqual(launched_env["OWNBROWSE_CEF_SESSION"], "synthetic")
                self.assertEqual(launched_env["OWNBROWSE_CEF_FAVORITES"], "synthetic")
                self.assertNotIn("OWNBROWSE_CEF_UI_DIR", launched_env)
                self.assertFalse(work.exists())


if __name__ == "__main__":
    unittest.main()
