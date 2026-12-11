import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest


module = importlib.util.spec_from_file_location(
    "vocal_trill_probe",
    Path(__file__).resolve().parents[1] / "scripts/probe-vocal-trill.py",
)
probe = importlib.util.module_from_spec(module)
module.loader.exec_module(probe)


def recording(active=True):
    t = np.arange(200) / 100
    return {
        "time": t,
        "f0": np.full(len(t), 220.0),
        "activation": np.full(len(t), float(active)),
    }


def row(i, singer, split, positive):
    return {
        "code": f"{i:016x}",
        "row": i,
        "singer": singer,
        "split": split,
        "category": "long-trill" if positive else "long-straight",
        "positive": positive,
    }


def save(path, value):
    path.write_text(json.dumps(value))


def test_constant_and_unvoiced_contours_do_not_become_trill_marks():
    for active in (True, False):
        c = recording(active)
        assert not probe.pitch_rule(c)["segments"]
        vector = probe.features(c, np.zeros(16000 * 2, dtype="float32"), 16000)
        if active:
            assert vector is not None and np.isfinite(vector).all()
        else:
            assert vector is None


def test_rejects_singer_leakage_and_contradictory_labels(tmp_path):
    rows = [row(11, "f9", "train", True), row(22, "f9", "confirm", False)]
    selection = {"revision": probe.REVISION, "rows": rows}
    save(tmp_path / "selection.json", selection)
    with pytest.raises(ValueError, match="disjoint singers"):
        probe.cohort(tmp_path)
    rows[1].update(singer="f8", positive=True)
    save(tmp_path / "selection.json", selection)
    with pytest.raises(ValueError, match="technique label"):
        probe.cohort(tmp_path)


def test_abstention_is_visible_and_a_missing_positive_is_still_a_miss(tmp_path):
    rows = [
        row(1, "f1", "train", True),
        row(2, "f2", "confirm", True),
        row(3, "f2", "confirm", False),
    ]
    sel = tmp_path / "selection.json"
    receipt = tmp_path / "audio-receipt.json"
    save(sel, {"revision": probe.REVISION, "rows": rows})
    save(receipt, [])
    prediction = tmp_path / probe.OUTPUT
    save(
        prediction,
        {
            "selectionSha256": probe.digest(sel),
            "receiptsSha256": probe.digest(receipt),
            "predictions": {
                rows[1]["code"]: {"A": True, "probability": None},
                rows[2]["code"]: {"A": True, "probability": 0.2},
            },
        },
    )
    with pytest.raises(ValueError, match="digest"):
        probe.score(tmp_path, tmp_path, "0" * 64)
    out = probe.score(tmp_path, tmp_path, probe.digest(prediction))
    assert out["decisionUnit"] == "recording" and out["abstainingHeldClipsB"] == 1
    assert out["confusion"]["B"]["all"] == {"FN": 1, "TN": 1}
    assert out["confusion"]["A"]["all"] == {"TP": 1, "FP": 1}
    save(receipt, ["changed"])
    with pytest.raises(ValueError, match="Changed cohort"):
        probe.score(tmp_path, tmp_path, probe.digest(prediction))
