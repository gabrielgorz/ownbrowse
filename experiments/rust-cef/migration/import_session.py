"""One-way import of Ownbrowse Electron state into a standalone session snapshot."""

import argparse
import json
from pathlib import Path
import subprocess

from import_bookmarks import import_snapshot, unique_object


def invalid_constant(_):
    raise ValueError("Invalid JSON constant")


def snapshot(raw):
    # Check duplicate keys before the JavaScript URL validator sees the same input.
    json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=invalid_constant)
    result = subprocess.run(["node", Path(__file__).with_name("session.cjs")],
                            input=raw, capture_output=True)
    if result.returncode != 0:
        raise ValueError("Invalid Electron state")
    return result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="explicit directory containing Electron state.json")
    parser.add_argument("destination", type=Path, help="new directory with an existing parent, outside source")
    args = parser.parse_args()
    try:
        import_snapshot(args.source, args.destination, "state.json", "session.json", snapshot,
                        "Invalid state.json (expected Electron state version 1 or 2)")
    except (OSError, ValueError) as exc:
        parser.exit(2, f"Import refused: {exc}\n")
    print("Imported session.json")


if __name__ == "__main__":
    main()
