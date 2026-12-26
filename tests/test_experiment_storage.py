from types import SimpleNamespace

import pytest

from server import experiment_storage as space


def test_preflight_checks_target_volume_before_creating_job(tmp_path, monkeypatch):
    def usage(path):
        assert path == tmp_path
        return SimpleNamespace(free=8 * space.GIB)

    monkeypatch.setattr(space.shutil, "disk_usage", usage)
    space.require_space(tmp_path / "missing", 300)
    with pytest.raises(SystemExit, match="reserve"):
        space.require_space(tmp_path / "missing", 1200, 4)
    assert not list(tmp_path.iterdir())


def test_usage_ignores_links_and_receipts_reports_unknown(tmp_path, monkeypatch):
    root = tmp_path / "data"
    root.mkdir()
    (root / "one.coro").write_bytes(b"123")
    (root / "two.wav").write_bytes(b"12345")
    (root / "storage-usage.json").write_bytes(b"{}")
    (root / "other").symlink_to(tmp_path, target_is_directory=True)
    (root / "link").symlink_to(root / "one.coro")
    monkeypatch.setattr(space, "private_bytes", lambda p: 0 if p.suffix == ".coro" else None)
    report = space.usage(root)
    assert report["logicalBytes"] == 8 and report["privateBytes"] is None
    assert report["categories"]["bundles"]["privateBytes"] == 0
