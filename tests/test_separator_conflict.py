import copy
import hashlib
import json

import numpy as np
import pytest
import soundfile as sf

from server import separator_conflict as conflict
from server.separator_agreement import analyze_window, merge_grids, scan_grid
from server.storage import Cancelled


def test_opposite_correspondence_is_separate_from_pitch_or_singer_identification():
    rng = np.random.default_rng(1024)
    left, right = rng.normal(size=(2, 32000))

    def check(a, b, c, d):
        return analyze_window([left + right, a, b, c, d], 8000, 7.0)

    assert check(left, right, right + 0.30 * left, left + 0.30 * right) == [(7.5, 10.5)]
    assert not check(left, right, left + 0.30 * right, right + 0.30 * left)
    assert not check(left, left, left, left)
    assert not check(left, right, right, left * 0)
    with pytest.raises(ValueError):
        check(left, right[:-1], right, left)


def test_two_different_contexts_must_cover_the_same_time_no_double_counting():
    a, b = scan_grid(44100 * 16)
    assert not set(a) & set(b) and a[0] == 0 and b[0] == 110250
    assert scan_grid(44100 * 10) == ([], [])
    assert merge_grids(
        [(1.0, 2.0), (1.8, 2.9), (6.0, 7.0)], [(1.9, 2.4), (6.95, 7.6)], minimum=0.3
    ) == [(1.9, 2.4)]
    assert not merge_grids([(1.0, 2.0)], [])


def test_optional_probe_never_changes_score_data_or_turns_an_unchecked_window_into_confirmation(
    tmp_path, monkeypatch
):
    p = {
        "source": {"kind": "audio", "analysis": {"leadOwnership": {"untouched": True}}},
        "parts": [{"id": "game-vocals", "notes": [{"midi": 60}]}],
    }
    old = copy.deepcopy(p)

    class Status:
        def update(self, *args):
            pass

        def check_cancelled(self):
            pass

    monkeypatch.setattr(conflict, "runtime_health", lambda: {"ready": False})
    assert conflict.attach(tmp_path, p, {}, Status()) is p
    out = conflict.attach(tmp_path, p, {"vocal_crosscheck": True}, Status())
    assert (
        out["source"]["analysis"]["separatorConflictReview"]["status"] == "unavailable"
    )
    assert out["parts"] == p["parts"] and p == old

    class Stop(Status):
        def check_cancelled(self):
            raise Cancelled()

    with pytest.raises(Cancelled):
        conflict.attach(tmp_path, p, {"vocal_crosscheck": True}, Stop())


def test_time_receipt_rejects_mismatched_inputs_or_intervals_outside_coverage():
    h = "f" * 64
    hashes = {"vocals": h, "lead": "e" * 64, "backing": "d" * 64}
    doc = {
        "version": "separator-conflict-1",
        "inputSha256": h,
        "modelSha256": conflict.MODEL_SHA,
        "configSha256": conflict.CONFIG_SHA,
        "engineRevision": conflict.ENGINE_REVISION,
        "stemSha256": hashes,
        "durationSeconds": 20.0,
        "sampleRate": 44100,
        "sourceFrames": 882000,
        "windows": 6,
        "covered": [[3.0, 17.0]],
        "intervals": [[6.0, 7.0]],
    }
    assert conflict.valid_receipt(doc, hashes, 882000)
    for patch in (
        {"inputSha256": "b" * 64},
        {"modelSha256": "x" * 64},
        {"stemSha256": None},
        {"sourceFrames": 12},
        {"intervals": [[2.0, 4.0]]},
        {"intervals": [[4.0, 5.0], [4.5, 6.0]]},
        {"covered": [[3.0, 21.0]]},
        {"intervals": [[4.0, float("nan")]]},
    ):
        assert not conflict.valid_receipt({**doc, **patch}, hashes, 882000)


@pytest.mark.parametrize("case", [
    "intact", "lead-identity", "unsigned", "vocals", "lead", "backing", "swapped",
    "changed-during-run", "unrelated-worker-pair", "unrelated-worker-config", "unrelated-worker-code",
])
def test_crosscheck_binds_both_model_outputs_to_the_same_separation(tmp_path, monkeypatch, case):
    from server import game

    paths = {name: tmp_path / f"stem-{name}.wav" for name in ("vocals", "lead", "backing")}
    for i, p in enumerate(paths.values(), 1):
        sf.write(p, np.full((4410, 2), 0.1 * i), 44100, subtype="PCM_16")

    def read_hashes():
        return {role: hashlib.sha256(path.read_bytes()).hexdigest() for role, path in paths.items()}

    expected = read_hashes()
    primary = tmp_path / ("lead-identity" if case == "lead-identity" else "backing/kara2")
    primary.mkdir(parents=True)
    basis = {"sha256": conflict.KARA_SHA, "input": str(paths["vocals"]), "samples": 4410,
             "sampleRate": 44100, "stemSha256": expected}
    if case == "unsigned":
        del basis["stemSha256"]
    (primary / "evidence.json").write_text(json.dumps(basis))
    if case in paths:
        paths[case].write_bytes(paths["lead" if case == "vocals" else "vocals"].read_bytes())
    if case == "swapped":
        lead, backing = paths["lead"].read_bytes(), paths["backing"].read_bytes()
        paths["lead"].write_bytes(backing)
        paths["backing"].write_bytes(lead)

    calls = []

    def worker(cmd, log, status, timeout):
        calls.append(cmd)
        actual = read_hashes()
        receipt = {"version": conflict.VERSION, "inputSha256": actual["vocals"], "stemSha256": actual,
                   "modelSha256": conflict.MODEL_SHA, "configSha256": conflict.CONFIG_SHA,
                   "engineRevision": "25f44ffb55ee3c301281bba21b2d6d311cb69ae2", "sourceFrames": 4410,
                   "durationSeconds": 0.1, "sampleRate": 44100, "windows": 0, "covered": [], "intervals": []}
        if case == "unrelated-worker-pair":
            actual["backing"], actual["lead"] = actual["lead"], actual["backing"]
        if case == "unrelated-worker-config":
            receipt["configSha256"] = "0" * 64
        if case == "unrelated-worker-code":
            receipt["engineRevision"] = "0" * 40
        if case == "changed-during-run":
            paths["backing"].write_bytes(paths["lead"].read_bytes())
        (tmp_path / "separator-crosscheck/result.json").write_text(json.dumps(receipt))

    class Status:
        def update(self, *args): pass
        def check_cancelled(self): pass

    monkeypatch.setattr(conflict, "runtime_health", lambda: {"ready": True})
    monkeypatch.setattr(game, "run_helper", worker)
    project = {"source": {"kind": "audio"}, "parts": [{"id": "game-vocals", "notes": [{"midi": 61}]}]}
    before = copy.deepcopy(project)
    out = conflict.attach(tmp_path, project, {"vocal_crosscheck": True}, Status())
    ok = case in ("intact", "lead-identity")
    review = out["source"]["analysis"][conflict.FIELD]
    assert review["status"] == ("checked" if ok else "failed")
    assert ("intervals" in review) == ok
    assert len(calls) == int(ok or case == "changed-during-run" or case.startswith("unrelated-worker"))
    assert project == before and out["parts"] == before["parts"]
