"""Local, best-effort storage accounting. Never a prediction cache or deletion policy."""
from __future__ import annotations

import argparse
import ctypes
import json
import math
import os
from pathlib import Path
import shutil
import stat
import struct
import sys

GIB = 1024 ** 3
RESERVE = 5 * GIB
_SNAPSHOT = "storage-usage.json"


def require_space(directory: Path, seconds: float, jobs: int = 1) -> None:
    """Allow for input+decoded original per job, 2 MiB/s of tracks, and worker scratch."""
    if jobs < 1 or not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("Expected a positive duration and job count")
    while not directory.exists():
        if directory == directory.parent:
            raise FileNotFoundError(directory)
        directory = directory.parent
    free = shutil.disk_usage(directory).free
    required = RESERVE + GIB + jobs * 256 * 1024 ** 2 + math.ceil(seconds * 2 * 1024 ** 2)
    if free < required:
        raise SystemExit(f"Coro batch paused: {free/GIB:.2f} GiB free, need ~{required/GIB:.2f} GiB "
                         f"including {RESERVE/GIB:g} GiB reserve. Reduce the batch or free space.")


def private_bytes(path: Path) -> int | None:
    """Darwin getattrlist: returned bitmap + ATTR_CMNEXT_PRIVATESIZE; never substitute st_blocks."""
    if sys.platform != "darwin":
        return None
    attrs = struct.pack("=HHIIIII", 5, 0, 0x80000000, 0, 0, 0, 8)
    data = ctypes.create_string_buffer(64)
    # FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED
    if ctypes.CDLL(None).getattrlist(os.fsencode(path), attrs, data, len(data), 0x21):
        return None
    length, _, _, _, _, returned, private = struct.unpack_from("=IIIIIIQ", data)
    return private if length >= 32 and returned == 8 else None


def category(path: Path) -> str:
    if path.suffix == ".coro":
        return "bundles"
    if path.name.startswith("source.") or path.name == "original.wav":
        return "inputs"
    if path.suffix == ".npz":
        return "features"
    if path.suffix in (".wav", ".flac", ".mp3", ".m4a", ".ogg"):
        return "audio"
    return "resultsAndOther"


def usage(directory: Path) -> dict:
    root = directory.resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(root)
    seen = set()
    groups = {}

    def fail(error):
        raise error

    for parent, _, files in os.walk(root, onerror=fail):
        for name in files:
            path = Path(parent) / name
            if name == _SNAPSHOT:
                continue
            info = path.lstat()
            key = info.st_dev, info.st_ino
            if not stat.S_ISREG(info.st_mode) or key in seen:
                continue
            seen.add(key)
            group = groups.setdefault(category(path), dict(files=0, logicalBytes=0, privateBytes=0))
            group["files"] += 1
            group["logicalBytes"] += info.st_size
            private = private_bytes(path) if info.st_nlink == 1 else None
            if private is None:
                group["privateBytes"] = None
            elif group["privateBytes"] is not None:
                group["privateBytes"] += private
    sizes = [g["privateBytes"] for g in groups.values()]
    return {"categories": groups, "logicalBytes": sum(g["logicalBytes"] for g in groups.values()),
            "privateBytes": None if None in sizes else sum(sizes)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--check", type=int, metavar="JOBS", help="Preflight instead of reporting usage")
    parser.add_argument("--seconds", type=float, default=300, help="Duration per job for --check")
    args = parser.parse_args()
    if args.check is not None:
        require_space(args.directory.resolve(), args.seconds * args.check, args.check)
    else:
        print(json.dumps(usage(args.directory), indent=2))
