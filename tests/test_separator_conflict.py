import copy

import numpy as np
import pytest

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
    doc = {
        "version": "separator-conflict-1",
        "inputSha256": h,
        "modelSha256": conflict.MODEL_SHA,
        "durationSeconds": 20.0,
        "sampleRate": 44100,
        "sourceFrames": 882000,
        "windows": 6,
        "covered": [[3.0, 17.0]],
        "intervals": [[6.0, 7.0]],
    }
    assert conflict.valid_receipt(doc, h, 882000)
    for patch in (
        {"inputSha256": "b" * 64},
        {"modelSha256": "x" * 64},
        {"sourceFrames": 12},
        {"intervals": [[2.0, 4.0]]},
        {"intervals": [[4.0, 5.0], [4.5, 6.0]]},
        {"covered": [[3.0, 21.0]]},
        {"intervals": [[4.0, float("nan")]]},
    ):
        assert not conflict.valid_receipt({**doc, **patch}, h, 882000)
