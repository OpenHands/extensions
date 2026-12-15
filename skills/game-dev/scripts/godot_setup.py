#!/usr/bin/env python3
"""Install Godot 4.4.1 and its single-thread Web export template, then print the editor's path.

The templates archive is ~1 GB, so only the Web entries are read, with HTTP range requests.
Files are staged and moved into place, so an interrupted run never leaves a partial file.
"""

import argparse
import contextlib
import hashlib
import io
import os
import platform
import stat
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

VERSION = "4.4.1"
RELEASE = f"https://github.com/godotengine/godot/releases/download/{VERSION}-stable"
TEMPLATES = f"Godot_v{VERSION}-stable_export_templates.tpz"
WEB_TEMPLATES = ("web_nothreads_release.zip", "web_nothreads_debug.zip")
TIMEOUT = 120


def editor_asset() -> tuple[str, str]:
    """The release asset for this machine, and the editor binary inside it."""
    system, machine = platform.system(), platform.machine().lower()
    if system == "Darwin":
        return (
            f"Godot_v{VERSION}-stable_macos.universal.zip",
            "Godot.app/Contents/MacOS/Godot",
        )
    if system == "Linux" and machine in ("x86_64", "amd64"):
        name = f"Godot_v{VERSION}-stable_linux.x86_64"
        return f"{name}.zip", name
    if system == "Linux" and machine in ("aarch64", "arm64"):
        name = f"Godot_v{VERSION}-stable_linux.arm64"
        return f"{name}.zip", name
    sys.exit(f"No Godot {VERSION} editor for {system} {machine}.")


def templates_dir() -> Path:
    if platform.system() == "Darwin":
        base = Path.home() / "Library/Application Support/Godot"
    else:
        base = (
            Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
            / "godot"
        )
    return base / "export_templates" / f"{VERSION}.stable"


def fetch(url: str, headers: dict[str, str] | None = None) -> bytes:
    request = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return response.read()


class RangeFile(io.RawIOBase):
    """A read-only, seekable view of a remote file, read with HTTP range requests."""

    def __init__(self, url: str):
        # Each read follows GitHub's redirect again: the signed URL it leads to expires.
        self.url = url
        request = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            content_range = response.headers.get("Content-Range", "")
        if not content_range.startswith("bytes 0-0/"):
            raise OSError(f"{url} does not support range requests.")
        self.size = int(content_range.rsplit("/", 1)[1])
        self.position = 0

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        base = {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[
            whence
        ]
        self.position = base + offset
        return self.position

    def read(self, size: int = -1) -> bytes:
        end = (
            self.size
            if size is None or size < 0
            else min(self.size, self.position + size)
        )
        if end <= self.position:
            return b""
        data = fetch(self.url, {"Range": f"bytes={self.position}-{end - 1}"})
        if len(data) != end - self.position:
            raise OSError(f"Short range read from {self.url}")
        self.position = end
        return data

    def readinto(self, buffer) -> int:
        data = self.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


def install_editor(root: Path) -> Path:
    asset, inner = editor_asset()
    editor = root / inner
    if editor.is_file():
        return editor
    sums = fetch(f"{RELEASE}/SHA512-SUMS.txt").decode()
    expected = next(
        (line.split()[0] for line in sums.splitlines() if line.endswith(asset)), None
    )
    if not expected:
        sys.exit(f"{asset} is not in the release's SHA512-SUMS.txt.")
    print(f"Downloading {asset}...", file=sys.stderr)
    data = fetch(f"{RELEASE}/{asset}")
    if hashlib.sha512(data).hexdigest() != expected:
        sys.exit(f"{asset} does not match its SHA-512 sum.")
    root.mkdir(parents=True, exist_ok=True)
    # The binary on Linux, Godot.app on macOS.
    top = Path(inner).parts[0]
    with tempfile.TemporaryDirectory(dir=root, prefix=".godot-setup-") as staging:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            archive.extractall(staging)
        staged = Path(staging) / inner
        staged.chmod(staged.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        # Skip if another run installed it meanwhile. A partial Godot.app is moved
        # into staging, deleted with it, so no install is ever half-deleted in place.
        if not editor.is_file():
            with contextlib.suppress(FileNotFoundError):
                if (root / top).is_dir():
                    os.replace(root / top, Path(staging) / ".partial")
            try:
                os.replace(Path(staging) / top, root / top)
            except OSError:
                # A directory cannot replace the one another run just moved in.
                if not editor.is_file():
                    raise
    return editor


def install_web_templates() -> Path:
    target = templates_dir()
    if all((target / name).is_file() for name in WEB_TEMPLATES):
        return target
    print("Reading the Web export templates...", file=sys.stderr)
    with zipfile.ZipFile(
        io.BufferedReader(RangeFile(f"{RELEASE}/{TEMPLATES}"), 1 << 20)
    ) as archive:
        target.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target, prefix=".godot-setup-") as staging:
            for name in (*WEB_TEMPLATES, "version.txt"):
                staged = Path(staging) / name
                # ZipFile.read checks the entry's CRC.
                staged.write_bytes(archive.read(f"templates/{name}"))
                os.replace(staged, target / name)
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    default = (
        Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
        / "godot-editor"
        / VERSION
    )
    parser.add_argument(
        "--dir", type=Path, default=default, help="where to put the editor"
    )
    args = parser.parse_args()
    editor = install_editor(args.dir)
    install_web_templates()
    print(editor)


if __name__ == "__main__":
    main()
