#!/usr/bin/env python3
"""Evaluation only: pitched trill versus other vocal techniques on disjoint singers.

Prepare a local directory with selection.json (revision, rows{code,singer,split,
category,positive}), audio-receipt.json (code,row,fileSha256,pcmSha256,rate,frames),
audio/<code>.wav and contours/<code>.npz from server.quality_runner.extract_f0.
The receipt hashes the decoded little-endian float32 mono samples prefixed with
"<sample rate>\0" for pcmSha256. Run `fit DIR OUT` and then `score DIR OUT
--expected-sha256 HASH` with the printed prediction digest. Nothing is fetched,
installed or attached to an upload. Labels describe a whole recorded exercise,
not the time, pitch or written symbol of a particular note.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from hashlib import file_digest, sha256
from itertools import groupby
import json
from pathlib import Path
import re

import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter
from scipy.signal import detrend

REVISION = "00fa241c9c941d8f6b1c5e640a1111e0e67a3815"
OUTPUT = "frozen-predictions.json"


def _pitch_window(p, valid, t):
    if len(t) < 4 or np.mean(valid) < 0.85:
        return
    if (
        max((sum(1 for _ in g) for val, g in groupby(valid) if not val), default=0)
        * (np.median(np.diff(t)))
        > 0.03001
    ):
        return
    raw = p[valid]
    times = t[valid]
    v = median_filter(raw, size=3, mode="nearest")
    centers = np.quantile(v, [0.2, 0.8])
    for _ in range(6):
        labels = v >= centers.mean()
        if not (labels.any() and (~labels).any()):
            return
        centers = np.array([v[~labels].mean(), v[labels].mean()])
    if not 0.85 <= np.diff(centers)[0] <= 3.5:
        return
    mid = centers.mean()
    state = bool(v[0] >= mid)
    states = []
    for value in v:
        if value > mid + 0.12:
            state = True
        elif value < mid - 0.12:
            state = False
        states.append(state)
    states = np.asarray(states)
    hop = float(np.median(np.diff(t)))
    cuts = np.r_[0, np.where(states[1:] != states[:-1])[0] + 1, len(v)]
    if not 0.25 <= states.mean() <= 0.75:
        return
    if any(
        np.subtract(*np.quantile(v[states == target], [0.75, 0.25])) > 0.55
        for target in (False, True)
    ):
        return
    lengths = [times[b - 1] + hop - times[a] for a, b in zip(cuts, cuts[1:])]
    interior = np.array(lengths[1:-1])
    if len(interior) < 5 or np.min(interior) < 0.03 - 1e-8:
        return
    rate = (len(lengths) - 1) / (2 * 0.8)
    if not 3 <= rate <= 12 or np.std(interior) / np.mean(interior) > 0.55:
        return
    return dict(lower=float(centers[0]), upper=float(centers[1]), rate=float(rate))


def pitch_rule(contour):
    t, f0, a = (contour[k] for k in ("time", "f0", "activation"))
    v = (a >= 0.55) & (f0 >= 70) & (f0 <= 1000) & np.isfinite(f0)
    p = 69 + 12 * np.log2(np.maximum(1.0, f0) / 440)
    rows = []
    for start in np.arange(0, max(0, t[-1] + np.median(np.diff(t)) - 0.8) + 1e-7, 0.1):
        i, j = np.searchsorted(t, [start - 1e-7, start + 0.8 - 1e-7])
        x = _pitch_window(p[i:j], v[i:j], t[i:j])
        rows.append((float(start), x))
    keep = []
    for flag, g in groupby(rows, key=lambda x: x[1] is not None):
        run = list(g)
        if flag and len(run) >= 3:
            seg = {
                "start": run[0][0],
                "end": run[-1][0] + 0.8,
                "windows": len(run),
                "centers": [
                    float(np.median([x[1][k] for x in run])) for k in ("lower", "upper")
                ],
                "rateHz": float(np.median([x[1]["rate"] for x in run])),
            }
            if keep and seg["start"] < keep[-1]["end"]:
                # Keep both estimates on overlapping positive spans; no new notes inferred.
                keep[-1]["end"] = max(keep[-1]["end"], seg["end"])
                keep[-1]["windows"] += seg["windows"]
            else:
                keep.append(seg)
    return {
        "duration": float(t[-1]),
        "eligibleFrames": int(v.sum()),
        "windows": len(rows),
        "positiveWindows": sum(x[1] is not None for x in rows),
        "segments": keep,
    }


def shape(signal):
    """Distribution, modulation spectrum and dwell-time features for one local signal."""
    n = len(signal)
    x = detrend(signal, type="linear")
    q = np.quantile(x, [0.05, 0.15, 0.25, 0.5, 0.75, 0.85, 0.95])
    iqr = q[4] - q[2]
    amp = q[-1] - q[0]
    dx = np.diff(x)
    dd = np.diff(dx)
    mid = (q[1] + q[-2]) / 2
    dist = np.sum((x - x.mean()) ** 2)
    opt = np.mean(x[x >= mid]) if np.any(x >= mid) else mid
    lower = np.mean(x[x < mid]) if np.any(x < mid) else mid
    optloss = np.sum(np.minimum((x - lower) ** 2, (x - opt) ** 2))
    frac = np.mean(x >= mid)
    sp = np.abs(np.fft.rfft(x * np.hanning(n), n=256)) ** 2
    fr = np.fft.rfftfreq(256, 0.01)
    band = (fr >= 2.5) & (fr <= 12.5)
    freq = fr[band][np.argmax(sp[band])]
    total = np.sum(sp[(fr >= 1) & (fr <= 35)]) + 1e-10

    def fmass(a, b):
        return np.sum(sp[(fr >= a) & (fr < b)]) / total

    state = x > mid
    ix = np.flatnonzero(state[1:] != state[:-1]) + 1
    st = np.diff(ix)
    lag = np.arange(8, 34)
    autoc = [
        np.dot(x[shift:], x[:-shift])
        / (
            np.sqrt(np.dot(x[shift:], x[shift:]) * np.dot(x[:-shift], x[:-shift]))
            + 1e-8
        )
        for shift in lag
    ]
    return [
        amp,
        iqr,
        np.median(abs(dx)),
        np.quantile(abs(dx), 0.85),
        np.median(abs(dd)),
        np.mean(abs(x - np.median(x)) < max(0.04, amp * 0.14)),
        np.mean(abs(dx) < max(0.025, amp * 0.045)),
        np.mean(dx > 0.02),
        frac,
        (opt - lower),
        1 - optloss / (dist + 1e-8),
        len(ix) / 1.6,
        np.std(st) / (np.mean(st) + 0.01) if len(st) > 1 else 0,
        freq,
        fmass(2.5, 5),
        fmass(5, 8),
        fmass(8, 12.5),
        fmass(12.5, 25),
        fmass(freq - 0.8, freq + 0.8),
        fmass(2 * freq - 1.2, 2 * freq + 1.2),
        float(max(autoc)),
        float(lag[np.argmax(autoc)] / 100),
        float(np.min(autoc)),
    ]


def audio_envelopes(wav, sr, t):
    width = round(sr * 0.04)
    idx = (t[:, None] * sr).round().astype(int) + np.arange(width) - width // 2
    frames = wav[np.clip(idx, 0, len(wav) - 1)].astype("float32")
    rms = np.sqrt((frames**2).mean(axis=1))
    spec = np.abs(np.fft.rfft(frames * np.hanning(width), axis=1)) ** 2
    f = np.fft.rfftfreq(width, 1 / sr)

    def band(lo, hi):
        return spec[:, (f >= lo) & (f < hi)].sum(axis=1)

    return 20 * np.log10(np.maximum(rms, 1e-6)), 10 * np.log10(
        (band(1800, 5500) + 1e-8) / (band(120, 1800) + 1e-8)
    )


def corr(x, y):
    a = x - x.mean()
    b = y - y.mean()
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))


def features(c, wav, sr):
    t, f0, act = c["time"], c["f0"], c["activation"]
    ok = (f0 >= 70) & (f0 <= 1000) & (act >= 0.55) & np.isfinite(f0)
    p = 69 + 12 * np.log2(np.maximum(1.0, f0) / 440)
    db, bright = audio_envelopes(wav, sr, t)
    xs = []
    for start in np.arange(0, t[-1] - 0.79 + 0.0000001, 0.1):
        i, j = np.searchsorted(t, [start - 0.000001, start + 0.8 - 0.000001])
        mask = ok[i:j]
        if len(mask) < 78 or mask.mean() < 0.75:
            continue
        bad = np.r_[False, ~mask, False]
        bounds = np.where(bad[1:] != bad[:-1])[0]
        if len(bounds) and np.max(bounds[1::2] - bounds[::2]) > 4:
            continue
        grid = t[i:j]
        pp = median_filter(np.interp(grid, grid[mask], p[i:j][mask]), 3, mode="nearest")
        en = db[i:j]
        br = bright[i:j]
        a = shape(pp)
        e = shape(en)
        b = shape(br)
        x = (
            a
            + e
            + b
            + [
                corr(pp, en),
                corr(np.abs(np.diff(pp)), np.abs(np.diff(en))),
                corr(pp, br),
                corr(en, br),
                e[0] / max(0.2, a[0]),
                b[0] / max(0.2, a[0]),
            ]
        )
        xs.append(x)
    if not xs:
        return None
    return np.nan_to_num(
        np.quantile(xs, [0.25, 0.5, 0.75, 0.9], axis=0).reshape(-1), posinf=0, neginf=0
    ).astype("float32")


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    with path.open("rb") as f:
        return file_digest(f, "sha256").hexdigest()


def write_once(path, value):
    with path.open("x", encoding="utf-8") as f:
        json.dump(value, f, sort_keys=True, allow_nan=False, separators=(",", ":"))


def cohort(directory):
    data = read(directory / "selection.json")
    if data["revision"] != REVISION:
        raise ValueError("Require the pinned VocalSet edition")
    rows = data["rows"]
    if (
        not rows
        or len(rows) > 10000
        or any(not re.fullmatch("[0-9a-f]{16}", str(x["code"])) for x in rows)
    ):
        raise ValueError("Invalid sample identifiers")
    if len({x["code"] for x in rows}) != len(rows) or len(
        {x["row"] for x in rows}
    ) != len(rows):
        raise ValueError("Duplicate sample")
    if any(
        type(x["positive"]) is not bool
        or x["positive"] != (x["category"] == "long-trill")
        for x in rows
    ):
        raise ValueError("Inconsistent performance technique label")
    train = {x["singer"] for x in rows if x["split"] == "train"}
    held = {x["singer"] for x in rows if x["split"] == "confirm"}
    if (
        not train
        or not held
        or train & held
        or any(x["split"] not in ("train", "confirm") for x in rows)
    ):
        raise ValueError("Require disjoint singers and both splits")
    return rows


def fit(directory, output):
    import sklearn
    from sklearn.ensemble import RandomForestClassifier

    output.mkdir(parents=True, exist_ok=True)
    if (output / OUTPUT).exists():
        raise ValueError("Frozen predictions already exist; use a new output directory")
    rows = cohort(directory)
    training = {x["code"]: x for x in rows if x["split"] == "train"}
    ids = sorted(x["code"] for x in rows)
    held = [i for i in ids if i not in training]
    sources = read(directory / "audio-receipt.json")
    rec = {x["code"]: x for x in sources}
    if (
        len(rec) != len(sources)
        or set(ids) != set(rec)
        or any(rec[x["code"]]["row"] != x["row"] for x in rows)
    ):
        raise ValueError("Audio receipt and selection differ")
    train_files = {rec[i]["fileSha256"] for i in training}
    train_pcm = {rec[i]["pcmSha256"] for i in training}
    vectors, baseline = {}, {}
    contour_hashes = {}
    for i in ids:
        path = directory / "audio" / f"{i}.wav"
        receipt = rec[i]
        wave, sr = sf.read(path, dtype="float32", always_2d=True)
        mono = wave.mean(axis=1).astype("<f4")
        pcm = sha256(str(sr).encode() + b"\0" + mono.tobytes()).hexdigest()
        if (
            digest(path) != receipt["fileSha256"]
            or pcm != receipt["pcmSha256"]
            or len(wave) != receipt["frames"]
            or sr != receipt["rate"]
            or (
                i not in training
                and (pcm in train_pcm or receipt["fileSha256"] in train_files)
            )
        ):
            raise ValueError("Changed audio or train/test overlap")
        contour_path = directory / "contours" / f"{i}.npz"
        contour_hashes[i] = digest(contour_path)
        with np.load(contour_path, allow_pickle=False) as z:
            c = {k: np.asarray(z[k]) for k in ("time", "f0", "activation")}
        t = c["time"]
        duration = len(wave) / sr
        if (
            t.ndim != 1
            or len(t) < 2
            or not all(v.shape == t.shape and np.isfinite(v).all() for v in c.values())
            or abs(t[0]) > 0.011
            or np.max(abs(np.diff(t) - 0.01)) > 0.0001
            or abs(t[-1] - duration) > 0.05
        ):
            raise ValueError(
                "FCPE contour must cover the complete recording on its native clock"
            )
        vectors[i] = features(c, mono, sr)
        baseline[i] = bool(pitch_rule(c)["segments"])
    train = [i for i in ids if i in training and vectors[i] is not None]
    cats = defaultdict(Counter)
    for i in train:
        x = training[i]
        cats[x["category"]][x["singer"]] += 1
    nneg = len(cats) - 1
    if "long-trill" not in cats or nneg < 1:
        raise ValueError("Need positive and negative training examples")
    weights = [
        (0.5 if training[i]["positive"] else 0.5 / nneg)
        / len(cats[training[i]["category"]])
        / cats[training[i]["category"]][training[i]["singer"]]
        for i in train
    ]
    clf = RandomForestClassifier(
        n_estimators=300,
        max_depth=7,
        min_samples_leaf=2,
        max_features="sqrt",
        random_state=121021,
        n_jobs=2,
    )
    clf.fit(
        np.stack([vectors[i] for i in train]),
        [int(training[i]["positive"]) for i in train],
        sample_weight=np.array(weights) * len(train),
    )
    predictions = {
        i: {
            "A": baseline[i],
            "probability": float(clf.predict_proba(vectors[i][None])[0, 1])
            if vectors[i] is not None
            else None,
        }
        for i in held
    }
    write_once(
        output / OUTPUT,
        {
            "selectionSha256": digest(directory / "selection.json"),
            "receiptsSha256": digest(directory / "audio-receipt.json"),
            "toolSha256": digest(Path(__file__)),
            "sklearnVersion": sklearn.__version__,
            "contourSha256": contour_hashes,
            "trainingClips": len(train),
            "predictions": predictions,
        },
    )
    return digest(output / OUTPUT)


def score(directory, output, expected):
    p = output / OUTPUT
    if digest(p) != expected:
        raise ValueError("Prediction digest does not match")
    d = read(p)
    held = {x["code"]: x for x in cohort(directory) if x["split"] == "confirm"}
    if (
        d["selectionSha256"] != digest(directory / "selection.json")
        or d["receiptsSha256"] != digest(directory / "audio-receipt.json")
        or set(d["predictions"]) != set(held)
    ):
        raise ValueError("Changed cohort")
    totals = {}
    abstentions = 0
    for arm in ("A", "B"):
        grouped = defaultdict(Counter)
        for i, x in held.items():
            v = d["predictions"][i]
            value = v["A"] if arm == "A" else v["probability"]
            hit = value is not None and value >= 0.5
            if value is None and arm == "B":
                abstentions += 1
            cell = ("T" if hit == x["positive"] else "F") + ("P" if hit else "N")
            for name in ["all", x["category"], f"singer:{x['singer']}"]:
                grouped[name][cell] += 1
        totals[arm] = dict(grouped)
    return {
        "predictionSha256": expected,
        "abstainingHeldClipsB": abstentions,
        "decisionUnit": "recording",
        "confusion": totals,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for cmd in ("fit", "score"):
        p = sub.add_parser(cmd)
        p.add_argument("directory", type=Path)
        p.add_argument("output", type=Path)
        if cmd == "score":
            p.add_argument("--expected-sha256", required=True)
    args = parser.parse_args()
    if args.command == "fit":
        print(fit(args.directory, args.output))
    else:
        value = score(args.directory, args.output, args.expected_sha256)
        write_once(args.output / "assessment.json", value)
        print(json.dumps({arm: v["all"] for arm, v in value["confusion"].items()}))
