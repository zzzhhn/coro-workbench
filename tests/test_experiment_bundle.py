import hashlib
import io
import shutil
import stat

import pytest

from server import audio_storage
from server.experiment_bundle import BLOCK, publish

FIRST = b"x" * (5 * BLOCK)
SECOND = b"!" + FIRST[1:3 * BLOCK] + b"changed" + FIRST[3 * BLOCK + 7:]


def write(target, content, delivery=False):
    publish(target, io.BytesIO(content), len(content), hashlib.sha256(content).hexdigest(), delivery=delivery)


@pytest.mark.parametrize("delta", [-1234, 0, 109])
def test_changed_blocks_are_independent_and_exact(tmp_path, monkeypatch, delta):
    previous = tmp_path / "old.coro"
    previous.write_bytes(FIRST)
    previous.chmod(0o400)
    clones = []

    def clone(src, dst):
        clones.append(src)
        shutil.copy2(src, dst)

    monkeypatch.setattr(audio_storage, "_clone", clone)
    target = tmp_path / "experiment.coro"
    desired = SECOND[:len(SECOND) + delta] + b"+" * max(0, delta)
    write(target, desired)
    assert clones == [previous]
    assert not previous.samefile(target)
    assert previous.read_bytes() == FIRST
    assert stat.S_IMODE(previous.stat().st_mode) == stat.S_IMODE(target.stat().st_mode) == 0o400
    previous.unlink()
    assert target.read_bytes() == desired and target.stat().st_nlink == 1
    with pytest.raises(FileExistsError):
        write(target, FIRST)
    assert target.read_bytes() == desired


def test_delivery_never_clones_and_unsupported_volumes_still_work(tmp_path, monkeypatch):
    (tmp_path / "old.coro").write_bytes(FIRST)
    calls = []

    def fail(src, dst):
        calls.append(src)
        raise OSError("no clone")

    monkeypatch.setattr(audio_storage, "_clone", fail)
    write(tmp_path / "delivery.coro", SECOND, delivery=True)
    assert not calls
    write(tmp_path / "new.coro", SECOND)
    assert calls
    for name in ("delivery.coro", "new.coro"):
        assert (tmp_path / name).read_bytes() == SECOND


@pytest.mark.parametrize("bad", [SECOND[:-1], SECOND + b"x", FIRST])
def test_bad_stream_never_publishes_or_leaves_scratch(tmp_path, bad):
    with pytest.raises(ValueError):
        publish(tmp_path / "bad.coro", io.BytesIO(bad), len(SECOND),
                hashlib.sha256(SECOND).hexdigest(), delivery=False)
    assert not list(tmp_path.iterdir())
