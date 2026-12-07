import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("import_session.py")


class ImportSessionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / "source"
        self.source.mkdir()
        self.state = self.source / "state.json"
        self.dest = self.root / "snapshot"

    def run_import(self, dest=None):
        return subprocess.run([sys.executable, "-B", SCRIPT, self.source, dest or self.dest],
                              capture_output=True, text=True)

    def test_preserves_public_session_only(self):
        tab = {"url": "https://example.test/path?q=1#part", "title": "Public"}
        state = {"version": 2, "activeSpace": 9, "credentials": "sentinel", "spaces": [
            {"id": 9, "private": True, "name": "Private", "color": "#123456", "tabs": [tab]},
            {"id": 5, "name": "Work", "color": "#123456", "cookie": "sentinel",
             "tabs": [{**tab, "active": True, "script": "sentinel"},
                      {"url": "about:blank"}, {"url": "javascript:void(0)"},
                      {"url": "https://user:password@example.test"}],
             "pinnedTabs": [{**tab, "favicon": "https://example.test/icon"},
                            {"url": "ownbrowse:welcome"}, {"url": "file:///tmp/no"}]},
            {"id": 3, "name": "Reading", "color": "#abcdef"},
        ]}
        raw = json.dumps(state).encode()
        self.state.write_bytes(raw)
        result = self.run_import()
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.dest / "session.json"
        self.assertEqual(json.loads(output.read_bytes()), {
            "format": "ownbrowse-cef-session-v1", "activeSpace": 5, "spaces": [
                {"id": 5, "name": "Work", "color": "#123456", "tabs": [{**tab, "active": True}],
                 "pinnedTabs": [tab]},
                {"id": 3, "name": "Reading", "color": "#abcdef", "tabs": [], "pinnedTabs": []},
            ]})
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertNotEqual(self.run_import().returncode, 0)
        self.assertEqual(self.state.read_bytes(), raw)
        self.assertEqual(list(self.source.iterdir()), [self.state])

    def test_legacy_state_preserves_pins_but_not_open_tabs(self):
        tab = {"url": "HTTP://example.test:8080/path", "title": "Legacy"}
        self.state.write_text(json.dumps({"spaces": [
            {"id": 2, "name": "Old", "color": "#abcdef", "pinnedTabs": [tab], "tabs": [tab]},
        ]}))
        result = self.run_import()
        self.assertEqual(result.returncode, 0, result.stderr)
        space = json.loads((self.dest / "session.json").read_bytes())["spaces"][0]
        self.assertEqual(space["pinnedTabs"], [tab])
        self.assertEqual(space["tabs"], [])

    def test_refuses_invalid_inputs_without_writing(self):
        for raw in ('{', '{"spaces":[]}', '{"version":3,"spaces":[]}', '{"spaces":[],"spaces":[]}'):
            with self.subTest(raw=raw):
                self.state.write_text(raw)
                self.assertNotEqual(self.run_import().returncode, 0)
                self.assertFalse(self.dest.exists())
                self.assertEqual(self.state.read_text(), raw)

    def test_refuses_source_links_and_destination_inside_source(self):
        fixture = self.root / "other.json"
        fixture.write_text('{"spaces":[{"id":1,"name":"Work","color":"#123456"}]}')
        self.state.symlink_to(fixture)
        self.assertNotEqual(self.run_import().returncode, 0)
        self.assertFalse(self.dest.exists())
        self.state.unlink()
        self.state.write_bytes(fixture.read_bytes())
        child = self.source / "snapshot"
        self.assertNotEqual(self.run_import(child).returncode, 0)
        self.assertFalse(child.exists())
