"""Publish a new, byte-identical .coro, sharing unchanged blocks on APFS."""
from __future__ import annotations

import hashlib
import heapq
import os
from pathlib import Path
import sys
import tempfile
from typing import BinaryIO

from . import audio_storage

BLOCK = 64 * 1024


def _seed(folder: Path, stage: Path, prefix: bytes, size: int) -> bool:
    clone = audio_storage._clone
    if clone is None or len(prefix) < 2 * BLOCK:
        return False

    def candidates():
        for path in folder.glob("*.coro"):
            try:
                info = audio_storage._regular(path)
                if abs(info.st_size - size) <= max(1024 ** 2, size // 20):
                    yield info.st_mtime_ns, path
            except (OSError, ValueError):
                continue

    # Skip ZIP timestamps in the first block. This sample only selects a template;
    # every block is checked below, including those that happen to look identical.
    for _, path in heapq.nlargest(32, candidates()):
        try:
            with path.open("rb") as source:
                source.seek(BLOCK)
                if source.read(BLOCK) != prefix[BLOCK:]:
                    continue
            clone(path, stage)
            if audio_storage._regular(stage).st_ino == path.lstat().st_ino:
                raise ValueError("expected an independent clone")
            stage.chmod(0o600)
            return True
        except (OSError, ValueError):
            stage.unlink(missing_ok=True)
    return False


def publish(target: Path, stream: BinaryIO, size: int, sha256: str, *, delivery: bool) -> None:
    if target.suffix != ".coro" or size <= 0:
        raise ValueError("expected a nonempty .coro")
    if os.path.lexists(target):
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".coro-stage-") as scratch:
        stage = Path(scratch) / "bundle"
        prefix = stream.read(BLOCK * 2)
        seeded = not delivery and _seed(target.parent, stage, prefix, size)
        if not seeded:
            stage.touch(mode=0o600, exist_ok=False)
        with stage.open("r+b", buffering=0) as out:
            pos = 0
            data = prefix
            while data:
                if pos + len(data) > size:
                    raise ValueError("oversized bundle stream")
                if not seeded or os.pread(out.fileno(), len(data), pos) != data:
                    out.seek(pos)
                    if out.write(data) != len(data):
                        raise OSError("short bundle write")
                pos += len(data)
                data = stream.read(BLOCK)
            if pos != size:
                raise ValueError("short bundle stream")
            out.truncate(size)
            os.fsync(out.fileno())
        digest = hashlib.sha256()
        with stage.open("rb") as check:
            while block := check.read(BLOCK):
                digest.update(block)
        if digest.hexdigest() != sha256:
            raise ValueError("bundle verification failed")
        stage.chmod(0o400)
        # Atomic no-overwrite publish of our private staging inode, never the reference.
        os.link(stage, target)
        stage.unlink()


if __name__ == "__main__":
    destination, length, expected, mode = sys.argv[1:]
    if mode not in ("delivery", "experiment"):
        raise SystemExit("invalid bundle mode")
    publish(Path(destination), sys.stdin.buffer, int(length), expected, delivery=mode == "delivery")
