"""File identities for the three role-labelled streams of one KARA2 run."""

import hashlib
from pathlib import Path

KARA2_SHA256 = "f90e997ad60af6bf25bac77ad02f5e127a564d363a2b60ecb41100cd83e4ba12"
ROLES = ("vocals", "lead", "backing")


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def job_stems(directory: Path) -> dict[str, Path]:
    return {role: directory / f"stem-{role}.wav" for role in ROLES}


def stem_hashes(paths: dict[str, Path]) -> dict[str, str]:
    if paths.keys() != set(ROLES) or any(p.is_symlink() or not p.is_file() for p in paths.values()):
        raise ValueError("Missing or redirected primary separator stream")
    return {role: file_sha256(path) for role, path in paths.items()}
