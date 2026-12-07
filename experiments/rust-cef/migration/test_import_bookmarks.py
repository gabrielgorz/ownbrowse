import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

SCRIPT = Path(__file__).with_name("import_bookmarks.py")
ELECTRON_BOOKMARKS = SCRIPT.resolve().parents[3] / "src" / "main" / "bookmarks.js"


class ImportBookmarksTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.source = self.root / "electron"
        self.source.mkdir()
        self.dest = self.root / "experiment"
        self.file = self.source / "bookmarks.json"
        self.kept = {"url": "https://example.test/keep", "title": "Before", "t": 1,
                     "folder": "f2", "order": 0, "icon": "star", "customTitle": True}
        self.removed = {"url": "https://example.test/remove", "title": "Remove", "t": 2}
        self.data = {"version": 2, "folders": [
            {"id": "f1", "name": "Work", "parent": "", "order": 0, "imported": True},
            {"id": "f2", "name": "Reading", "parent": "f1"}],
            "items": [self.kept, self.removed]}
        self.original = (json.dumps(self.data, indent=1) + "\n").encode()
        self.file.write_bytes(self.original)

    def run_import(self, source=None, dest=None):
        return subprocess.run([sys.executable, str(SCRIPT), str(source or self.source),
                               str(dest or self.dest)], capture_output=True, text=True)

    def read_as_electron(self):
        result = subprocess.run(["node", "-e",
            "const [rules, file] = process.argv.slice(1);"
            "const data = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));"
            "process.stdout.write(JSON.stringify(require(rules).cleanBookmarks(data)));",
            str(ELECTRON_BOOKMARKS), str(self.file)], check=True, capture_output=True, text=True)
        return json.loads(result.stdout)

    def reject(self, diagnostic, source=None, dest=None):
        result = self.run_import(source, dest)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn(diagnostic, result.stderr)

    def test_return_to_original_after_destination_edits(self):
        for name in ("Preferences", "session.json", "Login Data", "vault.json", "plugin.js"):
            (self.source / name).write_text("synthetic sentinel")
        (self.source / "Cookies").symlink_to("nonexistent")
        before = set(self.source.iterdir())
        before_electron = self.read_as_electron()
        result = self.run_import()
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.dest / "favorites.json"
        self.assertEqual(list(self.dest.iterdir()), [output])
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        snapshot = json.loads(output.read_text())
        self.assertEqual(snapshot, {"format": "ownbrowse-cef-favorites-v1",
                                    "folders": self.data["folders"], "items": self.data["items"]})

        added = {"url": "https://example.test/new", "title": "New", "t": 3}
        snapshot["items"] = [dict(self.kept, title="After"), added]
        snapshot["folders"][1]["name"] = "Renamed"
        output.write_text(json.dumps(snapshot))
        shutil.rmtree(self.dest)

        self.assertEqual(set(self.source.iterdir()), before)
        self.assertEqual(self.file.read_bytes(), self.original)
        restored = self.read_as_electron()
        self.assertEqual(restored, before_electron)
        self.assertEqual(restored["items"], [self.kept, self.removed])
        self.assertNotIn(added, restored["items"])
        self.assertEqual(restored["folders"][1]["name"], "Reading")

    def test_refuses_overwrite_and_nested_destination(self):
        self.dest.mkdir()
        sentinel = self.dest / "favorites.json"
        sentinel.write_bytes(b"keep")
        self.reject("already exists")
        self.reject("already exists", dest=self.source)
        self.reject("inside source", dest=self.source / "nested")
        self.assertEqual(sentinel.read_bytes(), b"keep")
        self.assertFalse((self.source / "nested").exists())

    def test_refuses_symlink_components_and_bookmarks(self):
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.reject("directory", source=alias / self.source.name)
        self.reject("directory", dest=alias / self.dest.name)
        self.dest.symlink_to(self.root / "missing")
        self.reject("already exists")
        self.dest.unlink()
        moved = self.file.rename(self.root / "data")
        self.file.symlink_to(moved)
        self.reject("bookmarks.json")
        self.assertFalse(self.dest.exists())
        self.assertEqual(moved.read_bytes(), self.original)

    def test_refuses_non_regular_or_linked_input(self):
        self.file.unlink()
        os.mkfifo(self.file)
        self.reject("regular")
        self.file.unlink()
        other = self.root / "other"
        other.write_bytes(self.original)
        os.link(other, self.file)
        self.reject("regular")
        self.assertFalse(self.dest.exists())

    def test_refuses_bad_input_without_creating_destination(self):
        for raw in (b"not json", b'{"version":1}', b'{"version":2,"version":2}',
                    json.dumps(dict(self.data, extra="ignored?")).encode(),
                    json.dumps(dict(self.data, items=[dict(self.kept, url="javascript:alert(1)")])).encode(),
                    json.dumps(dict(self.data, items=[dict(self.kept, url="https://u:p@example.test/")])).encode()):
            with self.subTest(raw=raw):
                self.file.write_bytes(raw)
                self.reject("Invalid bookmarks")
                self.assertFalse(self.dest.exists())
                self.assertEqual(self.file.read_bytes(), raw)


if __name__ == "__main__":
    unittest.main()
