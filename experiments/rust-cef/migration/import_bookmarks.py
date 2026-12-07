"""One-way import of Ownbrowse Electron v2 favorites into a standalone snapshot."""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import stat
from urllib.parse import urlsplit

DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
MAX_BYTES = 16 * 1024 * 1024


def open_path(path, stack):
    fd = os.open("/", DIRECTORY)
    stack.callback(os.close, fd)
    ancestors = {identity(fd)}
    for part in path.parts[1:]:
        try:
            fd = os.open(part, DIRECTORY, dir_fd=fd)
        except OSError as exc:
            raise ValueError("Expected an existing directory without symlinks") from exc
        stack.callback(os.close, fd)
        ancestors.add(identity(fd))
    return fd, ancestors


def identity(fd):
    info = os.fstat(fd)
    return info.st_dev, info.st_ino


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def require(condition):
    if not condition:
        raise ValueError("unsupported structure or value")


def record(value, required, optional):
    require(isinstance(value, dict) and required.keys() <= value.keys()
            and value.keys() <= required.keys() | optional.keys())
    require(all(type(field) is (required | optional)[key] for key, field in value.items()))
    if "order" in value:
        require(0 <= value["order"] < 2**53)


def snapshot(raw):
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    record(data, {"version": int, "folders": list, "items": list}, {})
    require(data["version"] == 2 and len(data["folders"]) <= 500 and len(data["items"]) <= 5000)
    parents = {}
    for folder in data["folders"]:
        record(folder, {"id": str, "name": str, "parent": str}, {"order": int, "imported": bool})
        key = folder["id"]
        require(re.fullmatch(r"f[0-9]+", key) and key not in parents and folder["name"].strip())
        parents[key] = folder["parent"]
    for key in parents:
        for _ in range(8):
            key = parents.get(key)
            if key == "":
                break
        else:
            raise ValueError("folder chain does not reach root")

    seen = set()
    for item in data["items"]:
        record(item, {"url": str, "title": str, "t": int}, {"folder": str,
                                                "order": int, "icon": str, "customTitle": bool})
        require(abs(item["t"]) < 2**53)
        address = item["url"]
        require(address.startswith(("http://", "https://"))
                and not re.search(r"[\\\x00-\x20\x7f]", address))
        url = urlsplit(address)
        require(url.hostname and url.username is None and address not in seen)
        require(item.get("folder", "") in parents.keys() | {""})
        require("icon" not in item or item["icon"] in {"bookmark", "star", "spark", "note"})
        seen.add(address)

    output = {"format": "ownbrowse-cef-favorites-v1", "folders": data["folders"], "items": data["items"]}
    return (json.dumps(output, ensure_ascii=True, indent=2) + "\n").encode("utf-8")


def import_snapshot(source, dest, filename, output_name, convert, invalid_message):
    paths = [source.absolute(), dest.absolute()]
    if any(".." in path.parts or path.anchor != "/" for path in paths) or paths[1] == Path("/"):
        raise ValueError("Use unambiguous paths without '..' and select a new destination directory")
    source, dest = paths

    with ExitStack() as stack:
        src, _ = open_path(source, stack)
        parent, ancestors = open_path(dest.parent, stack)
        if identity(src) in ancestors:
            raise ValueError("Destination cannot be inside source")
        try:
            os.stat(dest.name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError("Destination already exists")

        try:
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=src)
        except OSError as exc:
            raise ValueError(f"Cannot open source {filename} without following symlinks") from exc
        with os.fdopen(fd, "rb") as bookmarks:
            info = os.fstat(bookmarks.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError(f"Expected a regular {filename} file without hard links")
            raw = bookmarks.read(MAX_BYTES + 1)

        try:
            require(len(raw) <= MAX_BYTES)
            output = convert(raw)
        except (ValueError, RecursionError):
            raise ValueError(invalid_message) from None

        os.mkdir(dest.name, 0o700, dir_fd=parent)
        target = os.open(dest.name, DIRECTORY, dir_fd=parent)
        stack.callback(os.close, target)
        fd = os.open(output_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=target)
        with os.fdopen(fd, "wb") as favorites:
            favorites.write(output)


def import_bookmarks(source, dest):
    import_snapshot(source, dest, "bookmarks.json", "favorites.json", snapshot,
                    "Invalid bookmarks.json (expected supported Electron v2 favorites)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="explicit directory containing Electron bookmarks.json")
    parser.add_argument("destination", type=Path, help="new directory with an existing parent, outside source")
    args = parser.parse_args()
    try:
        import_bookmarks(args.source, args.destination)
    except (OSError, ValueError) as exc:
        parser.exit(2, f"Import refused: {exc}\n")
    print("Imported favorites.json")


if __name__ == "__main__":
    main()
