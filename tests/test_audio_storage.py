"""Synthetic, local fixtures only. No inference or access to the developer's data."""
import os
import shutil
import sys

import pytest

from server import audio_storage as storage
from server.storage import Cancelled, JobStatus, atomic_json, read_json


def job(root, digit, state="running"):
    path = root / (digit * 32)
    path.mkdir(parents=True)
    atomic_json(path / "status.json", {"id": path.name, "status": state})
    for name in ("source.wav", "original.wav", "analysis.wav", "stem-piano.wav",
                 "stem-vocals.wav", "stem-lead.wav"):
        (path / name).write_bytes(b"fresh" * 15000)
    return path


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.delenv("CORO_WAV_REFERENCE_DIR", raising=False)
    monkeypatch.delenv("CORO_WAV_DEDUP", raising=False)
    monkeypatch.setattr(storage, "_clone", shutil.copyfile)


def test_finish_shares_only_matching_generated_audio(tmp_path):
    old = job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    different = new / "stem-piano.wav"
    different.write_bytes(different.read_bytes()[:-1] + b"X")
    project = {"id": new.name, "parts": [{"notes": [42]}]}
    atomic_json(new / "project.json", project)
    files = [q for q in new.iterdir() if q.name != "status.json"]
    before = {q: (q.read_bytes(), q.stat()) for q in files}
    JobStatus(new).finish(project)
    assert read_json(new / "status.json")["project"] == project
    for q, (data, info) in before.items():
        assert q.read_bytes() == data
        assert q.stat().st_mtime_ns == info.st_mtime_ns
        assert q.stat().st_mode == info.st_mode
        assert (q.stat().st_ino != info.st_ino) == (q.name in {"analysis.wav", "stem-vocals.wav"})
    assert not (new / "analysis.wav").samefile(old / "analysis.wav")
    assert not list(new.glob(".coro-*"))


@pytest.mark.parametrize("state", ["running", "error", "queued", "cancelled"])
def test_unfinished_is_never_used(tmp_path, state):
    job(tmp_path, "a", state)
    assert storage.share_generated_wavs(job(tmp_path, "b")) == 0


def test_disabled_or_cancelled(tmp_path, monkeypatch):
    job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    monkeypatch.setenv("CORO_WAV_DEDUP", "off")
    assert storage.share_generated_wavs(new) == 0
    monkeypatch.delenv("CORO_WAV_DEDUP")
    (new / "cancelled").touch()
    with pytest.raises(Cancelled):
        JobStatus(new).finish({})


def test_reference_is_explicit_and_read_only(tmp_path, monkeypatch):
    old = job(tmp_path / "other", "a", "complete")
    new = job(tmp_path / "local", "b")
    before = {p: (p.read_bytes(), p.stat().st_ino) for p in old.iterdir()}
    assert storage.share_generated_wavs(new) == 0
    monkeypatch.setenv("CORO_WAV_REFERENCE_DIR", str(old.parent))
    assert storage.share_generated_wavs(new) == 3 * 75000
    (new / "stem-piano.wav").write_bytes(b"new experiment")
    assert before == {p: (p.read_bytes(), p.stat().st_ino) for p in old.iterdir()}


def test_never_replace_links_or_use_symlinked_jobs(tmp_path):
    old = job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    outside = tmp_path / "outside.wav"
    target = new / "stem-vocals.wav"
    os.link(target, outside)
    other = new / "stem-piano.wav"
    other.unlink()
    other.symlink_to(outside)
    assert storage.share_generated_wavs(new) == 75000
    assert target.samefile(outside) and other.is_symlink()
    moved = old.rename(tmp_path / "not-a-job")
    old.symlink_to(moved, target_is_directory=True)
    assert storage.share_generated_wavs(new) == 0


def test_clone_failure_is_not_an_analysis_failure(tmp_path, monkeypatch):
    job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    track = new / "analysis.wav"
    inode = track.stat().st_ino

    def fail(source, target):
        raise OSError("unsupported volume")

    monkeypatch.setattr(storage, "_clone", fail)
    JobStatus(new).finish({"id": new.name})
    assert read_json(new / "status.json")["status"] == "complete"
    assert track.stat().st_ino == inode
    assert not list(new.glob(".coro-*"))


def test_inflight_edit_and_corrupt_snapshot_are_not_overwritten(tmp_path, monkeypatch):
    old = job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    track = new / "analysis.wav"
    original = track.read_bytes()

    def bad_snapshot(source, target):
        target.write_bytes(b"X" + original[1:])

    monkeypatch.setattr(storage, "_clone", bad_snapshot)
    assert storage.share_generated_wavs(new) == 0
    assert track.read_bytes() == original

    def edit(source, target):
        shutil.copyfile(source, target)
        track.write_bytes(b"another writer")

    monkeypatch.setattr(storage, "_clone", edit)
    assert storage.share_generated_wavs(new) == 0
    assert track.read_bytes() == b"another writer"
    assert (old / track.name).read_bytes() == original
    assert not list(new.glob(".coro-*"))


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS clonefile")
def test_native_clone_has_independent_writes(tmp_path, monkeypatch):
    old = job(tmp_path, "a", "complete")
    new = job(tmp_path, "b")
    monkeypatch.setattr(storage, "_clone", storage._mac_clone)
    assert storage.share_generated_wavs(new) == 3 * 75000
    target = new / "stem-piano.wav"
    source = old / target.name
    assert not target.samefile(source)
    target.write_bytes(b"changed")
    assert source.read_bytes() == b"fresh" * 15000
    source.unlink()
    assert target.read_bytes() == b"changed"


def mp3_job(root, digit, state):
    path = job(root, digit, state)
    atomic_json(path / "request.json", {"id": path.name, "input": "source.mp3"})
    for name in storage.JOB_COPIES:
        target = path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"synthetic")
    return path


def test_local_mp3_copies_and_snapshot(tmp_path):
    old = mp3_job(tmp_path, "a", "complete")
    new = mp3_job(tmp_path, "b", "running")
    changed = new / "multi-source-models/source-energy.npz"
    changed.write_bytes(b"different")
    before = {new / n: (new / n).stat().st_ino for n in storage.JOB_COPIES}
    JobStatus(new).finish({"id": new.name})
    for path, inode in before.items():
        assert (path.stat().st_ino != inode) == (path != changed)
        assert path.read_bytes() == (b"different" if path == changed else b"synthetic")
    (new / "source.mp3").write_bytes(b"test")
    assert (old / "source.mp3").read_bytes() == b"synthetic"
    report = read_json(new / "storage-usage.json")
    assert report["clonedLogicalBytes"] == 3 * 75000 + (len(storage.JOB_COPIES) - 1) * 9
    assert report["categories"]["features"]["files"] == len(storage.JOB_COPIES) - 2


def test_never_share_mp3_across_roots_or_through_directory_links(tmp_path, monkeypatch):
    old = mp3_job(tmp_path / "elsewhere", "a", "complete")
    new = mp3_job(tmp_path / "local", "b", "running")
    monkeypatch.setenv("CORO_WAV_REFERENCE_DIR", str(old.parent))
    assert storage.share_generated_wavs(new) == 3 * 75000
    old.rename(new.parent / old.name)
    models = new / "multi-source-models"
    outside = models.rename(tmp_path / "outside")
    models.symlink_to(outside, target_is_directory=True)
    assert storage.share_generated_wavs(new) == 3 * 75000 + 3 * 9


def test_storage_failure_keeps_completed_results(tmp_path, monkeypatch):
    from server import experiment_storage
    new = mp3_job(tmp_path, "a", "running")
    def fail(_):
        raise OSError("report unavailable")
    monkeypatch.setattr(experiment_storage, "usage", fail)
    JobStatus(new).finish({"id": new.name})
    assert read_json(new / "status.json")["status"] == "complete"
