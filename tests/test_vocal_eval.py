#!/usr/bin/env python3
"""Generate authorized synthetic pure-tone references and falsify bad scores."""
from pathlib import Path
import json
import math
import subprocess
import sys
import wave

from scripts import vocal_eval as scorer
import numpy as np

DURATION = 24.
LEAD = [(1, 4, 60), (5, 8, 62), (9, 12, 64), (16, 20, 65)]
BACKING = [(2, 4, 67), (6, 8, 69), (10, 12, 67), (12.5, 15, 72)]
INSTRUMENT = [(0, DURATION, 52)]


def synthetic(path, rows, offset=0.):
    sample_count = round((DURATION + max(0., offset)) * scorer.SR)
    audio = np.zeros(sample_count)
    for start, end, midi in rows:
        left, right = (round((x + offset) * scorer.SR) for x in (start, end))
        begin = max(0, left)
        x = np.arange(begin, right) / scorer.SR
        hz = 440 * 2 ** ((midi - 69) / 12)
        audio[begin:right] = .5 * np.sin(2 * math.pi * hz * x)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(scorer.SR)
        w.writeframes((audio * 32767).astype("<i2").tobytes())


def score_file(path, lead, backing, view=None, mapped=False):
    def part(role, rows):
        notes = [{"id": str(i), "midi": pitch, "start": a, "duration": b-a, "velocity": .7}
                 for i, (a, b, pitch) in enumerate(rows)]
        return {"role": role, "id": role, "notes": notes}

    score = {
        "tempo": 120, "timeSignature": [4, 4], "measures": 6,
        "originalAudio": {"duration": DURATION, "tempo": 60, "offsetSeconds": 0},
        "parts": [part("lead", lead), part("harmony", backing)],
    }
    if mapped:
        score["arrangement"] = {"measureMap": [1, 2, 3, 4, 4, 6]}
    if view:
        score = {"workspace": {view: score}}
    path.write_text(json.dumps(score))
    return path


def run(root):
    lead, backing, instrument = (root / name for name in ("lead.wav", "backing.wav", "inst.wav"))
    synthetic(lead, LEAD, .25)
    synthetic(backing, BACKING, -.25)
    synthetic(instrument, INSTRUMENT)
    variants = {
        "exact": (LEAD, BACKING),
        "octave": ([(a, b, p + 12) for a, b, p in LEAD], BACKING),
        "missing_phrase": (LEAD[1:], BACKING),
        "backing_hijacked": (LEAD + BACKING, []),
        "instrument_leak": (LEAD + [(20.5, 23, 52)], BACKING),
        "blank": ([], []),
    }
    files = {name: score_file(root / (name + ".json"), *rows) for name, rows in variants.items()}
    files["duplicate_map"] = score_file(root / "duplicate.json", LEAD, BACKING, mapped=True)
    output = root / "results.json"
    base = [sys.executable, "-B", str(Path(scorer.__file__)),
            "--lead-stem", str(lead), "--lead-offset", ".25",
            "--backing-stem", str(backing), "--backing-offset", "-.25",
            "--instrument-stem", str(instrument), "--segment", "pure backing,12.5,15",
            "--output", str(output)]
    args = [value for name, path in files.items() for value in ("--score", f"{name}={path}")]
    subprocess.run(base + args, check=True)
    result = json.loads(output.read_text())
    scores = {k: v["whole"] for k, v in result["evaluations"].items()}
    exact = scores["exact"]
    assert exact["verdict"] == "pass" and exact["score"] >= 95
    assert exact["metrics"]["phrase"]["complete"]["denominator"] == 4
    assert result["referenceExposure"]["clearPureBackingSeconds"] >= 2.
    assert scores["octave"]["verdict"] == "fail" and not scores["octave"]["gates"]["stablePitch75"]
    assert scores["octave"]["metrics"]["pitch"]["octaveOff"]["ratio"] > .95
    assert scores["missing_phrase"]["metrics"]["phrase"]["wholePhraseMissing"]["numerator"] == 1
    assert not scores["missing_phrase"]["gates"]["noWholePhraseMissing"]
    assert scores["backing_hijacked"]["metrics"]["backing"]["pureBackingSoloIntrusion"]["ratio"] > .95
    assert scores["backing_hijacked"]["metrics"]["pitch"]["multipleSoloPitches"]["ratio"] > .25
    assert not scores["instrument_leak"]["gates"]["instrumentIntrusionRunBelow1s"]
    assert scores["blank"]["verdict"] == "fail"
    assert scores["duplicate_map"]["verdict"] == "insufficient evidence"
    assert scores["duplicate_map"]["score"] is None
    assert {s["label"] for s in result["evaluations"]["exact"]["segments"]} >= {"pure backing", "lead rest"}

    workspace = score_file(root / "arrangement.json", LEAD, BACKING, view="arrangement")
    subprocess.run(base + ["--score", f"workspace={workspace}", "--view", "arrangement"], check=True)
    workspace_result = json.loads(output.read_text())["evaluations"]["workspace"]
    assert workspace_result["candidate"]["inputView"] == "arrangement"
    assert workspace_result["whole"]["score"] == exact["score"]

    no_pure = root / "overlap_only.wav"
    synthetic(no_pure, BACKING[:-1])
    base[base.index(str(backing))] = str(no_pure)
    base[base.index("-.25")] = "0"
    no_pure_score = score_file(root / "overlap_only.json", LEAD, BACKING[:-1])
    subprocess.run(base + ["--score", f"overlap_only={no_pure_score}"], check=True)
    only = json.loads(output.read_text())
    metrics = only["evaluations"]["overlap_only"]["whole"]
    assert only["referenceExposure"]["clearPureBackingSeconds"] == 0
    assert metrics["metrics"]["backing"]["pureBackingSoloIntrusion"]["denominator"] == 0
    assert metrics["gates"]["pureBackingIntrusionAtMost10"] is None
    assert metrics["verdict"] == "pass"

    missing_backing = base[:base.index("--backing-stem")] + base[base.index("--instrument-stem"):]
    subprocess.run(missing_backing + ["--score", f"missing_reference={files['exact']}"], check=True)
    missing = json.loads(output.read_text())["evaluations"]["missing_reference"]["whole"]
    assert missing["verdict"] == "insufficient evidence" and missing["weightedSupport"] == 80


def test_independent_vocal_evaluation(tmp_path):
    run(tmp_path)


def test_same_waveform_in_different_containers_is_not_a_second_role(tmp_path):
    lead, other = tmp_path / 'lead.wav', tmp_path / 'guitar.flac'
    synthetic(lead, LEAD)
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(lead), str(other)], check=True)
    assert scorer.digest(lead) != scorer.digest(other)
    output = tmp_path / 'invalid.json'
    project = score_file(tmp_path / 'input.json', LEAD, BACKING)
    result = subprocess.run([sys.executable, str(Path(scorer.__file__)), '--lead-stem', str(lead),
                             '--instrument-stem', str(other), '--score', f'input={project}',
                             '--output', str(output)], capture_output=True, text=True)
    assert result.returncode == 2 and 'Duplicate decoded audio' in result.stderr
    assert not output.exists()
