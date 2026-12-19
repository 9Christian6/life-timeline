"""Copy older on-device media from Timeline's Android index."""

import hashlib
import json
import os
import re
import shlex
import tempfile
import time
from datetime import date
from pathlib import Path, PurePosixPath


MEDIA_SUFFIXES = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".heic", ".heif",
    ".dng", ".tif", ".tiff", ".mp4", ".mov", ".webm", ".m4v",
}
SHARED_VOLUME = re.compile(r"^/storage/(emulated/0|[\da-fA-F]{4}-[\da-fA-F]{4})/(.+)$")


def get_items(text, before, archive):
    for entry in json.loads(text):
        try:
            path = entry["path"]
            match = SHARED_VOLUME.fullmatch(path)
            if match is None or date.fromisoformat(entry["date"]) >= before:
                continue
            relative = PurePosixPath(match[2])
            if (
                relative.is_absolute()
                or any(part.startswith(".") for part in relative.parts)
                or relative.parts[:2] in (("Android", "data"), ("Android", "obb"))
            ):
                continue
            if (
                relative.suffix.lower() not in MEDIA_SUFFIXES
                or type(entry["length"]) is not int
                or entry["length"] <= 0
                or type(entry["captured"]) is not int
            ):
                continue
            destination = archive / match[1].replace("/", "-") / Path(*relative.parts)
            if not destination.resolve().is_relative_to(archive):
                continue
            yield path, destination, entry["length"], entry["captured"]
        except (KeyError, TypeError, ValueError):
            continue


def matching_files(backup, wanted):
    matches = {}
    if not wanted or not backup.is_dir():
        return matches
    for directory, folders, files in os.walk(backup):
        folders[:] = [name for name in folders if not name.startswith(".") and name != "thumbnails"]
        for name in files:
            if name in wanted:
                file = Path(directory) / name
                if file.is_file() and not file.is_symlink():
                    matches.setdefault(name, []).append(file)
    return matches


def already_backed_up(phone, remote, files, length):
    matching_size = [file for file in files if file.stat().st_size == length]
    if not matching_size:
        return False
    # adb shell interprets arguments in the device shell, unlike adb pull.
    result = phone("shell", "sha256sum -- " + shlex.quote(remote), check=False)
    if result.returncode or not result.stdout.split():
        return False
    digest = result.stdout.split()[0]
    for file in matching_size:
        with file.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() == digest:
                return True
    return False


def import_photos(phone, source_dir, cutoff_file, backup, archive):
    if not cutoff_file.is_file():
        return
    before = date.fromisoformat(cutoff_file.read_text().strip())
    index = phone("shell", "cat", f"{source_dir}/media-index.json", check=False)
    if index.returncode:
        return
    archive = archive.resolve()
    items = [
        item for item in get_items(index.stdout, before, archive)
        if not (item[1].is_file() and item[1].stat().st_size == item[2])
    ]
    candidates = matching_files(backup, {item[1].name for item in items})
    deadline = time.monotonic() + 300
    imported = 0
    for remote, destination, length, timestamp in items:
        if time.monotonic() >= deadline:
            break
        if already_backed_up(phone, remote, candidates.get(destination.name, ()), length):
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(prefix=".import-", dir=destination.parent, delete=False) as staged:
            temporary = Path(staged.name)
        try:
            result = phone("pull", remote, str(temporary), check=False, timeout=120)
            if result.returncode or temporary.stat().st_size != length:
                continue
            seconds = timestamp / 1000
            os.utime(temporary, (seconds, seconds))
            temporary.replace(destination)
            imported += 1
        finally:
            temporary.unlink(missing_ok=True)
    if imported:
        print(f"Imported {imported} older photos or videos from the Pixel.")
