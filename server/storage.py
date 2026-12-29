from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path

JOB_ID = re.compile(r"^[a-f0-9]{32}$")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def atomic_json(path: Path, value: dict) -> None:
    temp = path.with_suffix(f".tmp-{os.getpid()}")
    with temp.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, allow_nan=False)
    temp.replace(path)


def read_json(path: Path) -> dict:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


class Cancelled(Exception):
    pass


class JobStatus:
    def __init__(self, directory: Path):
        self.directory = directory
        self.path = directory / "status.json"
        self.cancel_path = directory / "cancelled"

    def check_cancelled(self) -> None:
        if self.cancel_path.exists():
            raise Cancelled()

    def update(self, progress: int, stage: str, message: str, **extra: object) -> None:
        self.check_cancelled()
        current = read_json(self.path)
        current.update(status="running", progress=progress, stage=stage, message=message, updatedAt=utc_now(), **extra)
        atomic_json(self.path, current)
        from .pipeline_manifest import record
        record(self.directory, stage, progress, message)

    def waiting(self, message: str) -> None:
        """Keep a queued job queued while it waits for the machine-wide lock."""
        self.check_cancelled()
        current = read_json(self.path)
        current.update(stage="queued", message=message, updatedAt=utc_now())
        atomic_json(self.path, current)
        from .pipeline_manifest import record
        record(self.directory, "queued", 0, message)

    def finish(self, project: dict) -> None:
        self.check_cancelled()
        current = read_json(self.path)
        # Inference and evidence are final; the worker still owns this job.
        # Storage optimization must never turn a good analysis into a failure.
        owned = current.get("status") == "running" and current.get("id") == self.directory.name
        shared = 0
        if owned:
            try:
                from .audio_storage import share_generated_wavs
                shared = share_generated_wavs(self.directory)
                if shared:
                    logging.getLogger(__name__).info("Coro shared %d logical bytes via copy-on-write", shared)
            except Exception:
                logging.getLogger(__name__).warning("Optional storage sharing skipped", exc_info=True)
        self.check_cancelled()
        current.update(status="complete", progress=100, stage="complete", message="分析完成，请校对节拍、音高和乐器候选。", project=project, updatedAt=utc_now())
        atomic_json(self.path, current)
        from .pipeline_manifest import record
        record(self.directory, "complete", 100, "complete")
        if owned and JOB_ID.fullmatch(self.directory.name) and (self.directory / "request.json").is_file():
            try:
                from .experiment_storage import usage
                snapshot = usage(self.directory)
                snapshot.update(measuredAt=utc_now(), clonedLogicalBytes=shared)
                atomic_json(self.directory / "storage-usage.json", snapshot)
            except Exception:
                logging.getLogger(__name__).warning("Optional storage report skipped", exc_info=True)

    def fail(self, message: str) -> None:
        if self.cancel_path.exists():
            return
        current = read_json(self.path)
        current.update(status="error", stage="error", message=message, error=message, updatedAt=utc_now())
        atomic_json(self.path, current)

    def read(self) -> dict:
        current = read_json(self.path)
        if self.cancel_path.exists():
            current.update(status="cancelled", stage="cancelled", message="分析已取消。已上传的原始音频仍保留在本机。")
            current.pop("project", None)
        return current
