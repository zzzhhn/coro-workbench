"""Share storage after inference, never reuse predictions or modify reference jobs."""
from __future__ import annotations

import ctypes
import heapq
import os
import stat
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

from .storage import JOB_ID, read_json

STEMS = ("bass", "drums", "guitar", "other", "piano", "vocals")
JOB_COPIES = (
    "source.mp3", "original.wav", "quality-models/piano-activations.npz",
    "multi-source-models/source-energy.npz", "multi-source-models/piano-activations.npz",
    "multi-source-models/piano-mixture/piano-activations.npz",
)


def _mac_clone(source: Path, target: Path) -> None:
    # CLONE_NOFOLLOW. Never fall back to hard links or a full copy.
    if ctypes.CDLL(None, use_errno=True).clonefile(os.fsencode(source), os.fsencode(target), 1):
        raise OSError(ctypes.get_errno(), "clonefile failed")


_clone = _mac_clone if sys.platform == "darwin" else None


def _regular(path: Path) -> os.stat_result:
    info = path.lstat()
    if not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size > 0
            and info.st_uid == os.getuid() and not getattr(info, "st_flags", 0)):
        raise ValueError("not a private generated file")
    return info


def _identity(info: os.stat_result) -> tuple[int, ...]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _share(source: Path, fresh: Path, temp: Path) -> int:
    """Compare the actual clone, not the source path, before atomic replacement."""
    old, new = _regular(source), _regular(fresh)
    if (old.st_size, old.st_gid, old.st_mode) != (new.st_size, new.st_gid, new.st_mode):
        return 0
    _clone(source, temp)
    try:
        cloned = _regular(temp)
        if (cloned.st_ino in (old.st_ino, new.st_ino) or cloned.st_mode != new.st_mode
                or cloned.st_gid != new.st_gid or cloned.st_size != new.st_size):
            return 0
        with temp.open("rb") as a, fresh.open("rb") as b:
            while True:
                chunk = a.read(256 * 1024)
                if chunk != b.read(256 * 1024):
                    return 0
                if not chunk:
                    break
        if _identity(_regular(temp)) != _identity(cloned):
            return 0
        os.utime(temp, ns=(new.st_atime_ns, new.st_mtime_ns))
        if (_identity(_regular(fresh)) != _identity(new)
                or _identity(_regular(source)) != _identity(old)):
            return 0
        temp.replace(fresh)
        return new.st_size
    finally:
        temp.unlink(missing_ok=True)


def _recent(root: Path, current: Path) -> Iterator[Path]:
    if not root.is_dir() or root.resolve() != root.absolute():
        return

    def candidates():
        for entry in root.iterdir():
            if entry == current or not JOB_ID.fullmatch(entry.name):
                continue
            try:
                info = entry.lstat()
                if stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid():
                    yield info.st_mtime_ns, entry
            except OSError:
                continue
    for _, path in heapq.nlargest(32, candidates()):
        yield path


def _mp3_job(directory: Path) -> bool:
    try:
        path = directory / "request.json"
        if _regular(path).st_size > 64 * 1024:
            return False
        request = read_json(path)
        return (isinstance(request, dict) and request.get("id") == directory.name
                and request.get("input") == "source.mp3")
    except (OSError, ValueError):
        return False


def share_generated_wavs(directory: Path) -> int:
    """Return logical bytes cloned, not an estimate of free disk space."""
    if _clone is None or os.environ.get("CORO_WAV_DEDUP", "").lower() == "off":
        return 0
    if not JOB_ID.fullmatch(directory.name) or directory.resolve() != directory.absolute():
        return 0
    analysis = directory / "analysis.wav"
    try:
        size = _regular(analysis).st_size
    except (OSError, ValueError):
        return 0
    roots = [directory.parent]
    reference = os.environ.get("CORO_WAV_REFERENCE_DIR")
    if reference and Path(reference).is_absolute() and Path(reference) != directory.parent:
        roots.append(Path(reference))

    # A matching decoded segment selects one job. Each stem must then pass its
    # own comparison: separation models/parameters can differ on the same input.
    for root in roots:
        for job in _recent(root, directory):
            try:
                previous = job / analysis.name
                if _regular(previous).st_size != size or (job / "cancelled").exists():
                    continue
                status = job / "status.json"
                if _regular(status).st_size > 4 * 1024 * 1024:
                    continue
                result = read_json(status)
                if (not isinstance(result, dict) or result.get("status") != "complete"
                        or result.get("id") != job.name):
                    continue
            except (OSError, ValueError):
                continue
            with tempfile.TemporaryDirectory(dir=directory, prefix=".coro-wav-") as scratch:
                temp = Path(scratch) / "track"
                shared = _share(previous, analysis, temp)
                if not shared:
                    continue
                names = [f"stem-{stem}.wav" for stem in STEMS]
                if root == directory.parent and _mp3_job(job) and _mp3_job(directory):
                    names.extend(JOB_COPIES)
                for name in names:
                    try:
                        source, fresh = job / name, directory / name
                        if any(p.parent.resolve() != p.parent.absolute() for p in (source, fresh)):
                            continue
                        shared += _share(source, fresh, temp)
                    except (OSError, ValueError):
                        continue
                return shared
    return 0
