#!/usr/bin/env python3
"""Mirror Life Timeline's desktop journal and route sources over authorized USB."""

import fcntl
from functools import partial
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid
import zipfile

from android_photos import import_photos


APP_ID = "io.github.lifetimeline"
PHONE_DIR = f"/sdcard/Android/data/{APP_ID}/files"
PHONE_ARCHIVE = f"{PHONE_DIR}/desktop-library.zip"
ROUTE_TYPES = {".walk", ".walk2", ".gpx", ".kml"}
MAX_SOURCE = 16 * 1024 * 1024


def adb(*args, check=True, serial=None, timeout=30):
    target = ["-s", serial] if serial else ["-d"]
    return subprocess.run(
        ["adb", *target, *args], check=check, timeout=timeout, capture_output=True, text=True
    )


def add_source(archive, path, name):
    with path.open("rb") as source:
        contents = source.read(MAX_SOURCE + 1)
    if len(contents) > MAX_SOURCE:
        raise ValueError(f"{name} exceeds the Android import limit")
    archive.writestr(zipfile.ZipInfo(name), contents, compress_type=zipfile.ZIP_DEFLATED)


def archive_library(archive_path, journal, routes):
    with zipfile.ZipFile(archive_path, "w") as archive:
        add_source(archive, journal, "journal.txt")
        if not routes.exists():
            return
        for directory, folders, files in os.walk(routes, followlinks=False):
            folders[:] = sorted(f for f in folders if not f.startswith(".") and f != "thumbnails")
            for name in sorted(files):
                path = Path(directory) / name
                if (
                    not name.startswith(".")
                    and not path.is_symlink()
                    and path.is_file()
                    and path.suffix.lower() in ROUTE_TYPES
                ):
                    add_source(archive, path, "routes/" + path.relative_to(routes).as_posix())


def sync(config, journal, routes, backup, photo_archive):
    expected = config.read_text().strip()
    attached = adb("get-serialno", check=False)
    if not expected or attached.returncode or attached.stdout.strip() != expected:
        return
    phone = partial(adb, serial=expected)
    if not phone("shell", "pm", "path", APP_ID, check=False).stdout.startswith("package:"):
        return
    mirror_journal_and_walks(phone, journal, routes)
    import_photos(phone, PHONE_DIR, config.with_name("android-photo-before"), backup, photo_archive)


def mirror_journal_and_walks(phone, journal, routes):
    with tempfile.TemporaryDirectory(prefix="life-timeline-mirror-") as directory:
        archive_path = Path(directory) / "desktop-library.zip"
        archive_library(archive_path, journal, routes)
        with archive_path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        existing = phone("shell", "sha256sum", PHONE_ARCHIVE, check=False)
        if existing.returncode == 0 and existing.stdout.split()[:1] == [digest]:
            return
        staged = f"{PHONE_DIR}/.desktop-library-{uuid.uuid4().hex}.zip"
        phone("shell", "mkdir", "-p", PHONE_DIR)
        try:
            phone("push", str(archive_path), staged)
            uploaded = phone("shell", "sha256sum", staged)
            if uploaded.stdout.split()[:1] != [digest]:
                raise ValueError("the Pixel archive did not match the desktop copy")
            phone("shell", "mv", "-f", staged, PHONE_ARCHIVE)
        finally:
            phone("shell", "rm", "-f", staged, check=False)
    print("Updated the Pixel journal and walks from the desktop library.")


def main():
    os.umask(0o077)
    home = Path.home()
    config_home = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")
    data_home = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
    config = config_home / "life-timeline/android-device"
    if not config.is_file():
        return
    journal = Path(os.environ.get("TIMELINE_JOURNAL") or home / "Documents/Tagebuch.txt")
    routes = Path(os.environ.get("TIMELINE_ROUTES") or data_home / "life-timeline/routes")
    backup = Path(os.environ.get("TIMELINE_PHOTOS") or home / "Pictures/Pixel")
    photo_archive = Path(os.environ.get("TIMELINE_ANDROID_PHOTOS") or data_home / "life-timeline/android-photo-archive")
    with config.with_name("android-library.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        sync(config, journal, routes, backup, photo_archive)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Android library sync failed: {error}", file=sys.stderr)
        sys.exit(1)
