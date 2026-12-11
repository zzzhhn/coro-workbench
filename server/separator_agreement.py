"""Locate two separators assigning the same waveforms to opposite branches.

This measures disagreement, not which source is musically the lead. Nothing here
uses a pitch, a lyric, a score, or the name of a recording.
"""

import math

import numpy as np
from scipy.signal import butter, resample_poly, sosfiltfilt

RATE = 8000
CHUNK_FRAMES = 11 * 44100
FILTERS = tuple(
    butter(4, b, btype="bandpass", fs=RATE, output="sos")
    for b in ((300, 1100), (1200, 3500))
)


def scan_grid(frames):
    last = frames - CHUNK_FRAMES
    if last < 110250:
        return [], []
    first = set(range(0, last + 1, 5 * 44100))
    other = set(range(110250, last + 1, 5 * 44100))
    # Never count the same end-aligned input as two independent contexts.
    if last not in other:
        first.add(last)
    return sorted(first), sorted(other)


def _union(spans):
    result = []
    for lo, hi in sorted(spans):
        if hi <= lo:
            continue
        if result and lo <= result[-1][1] + 1e-8:
            result[-1] = (result[-1][0], max(result[-1][1], hi))
        else:
            result.append((lo, hi))
    return result


def merge_grids(left, right, minimum=0.0):
    a, b = _union(left), _union(right)
    i = j = 0
    overlap = []
    while i < len(a) and j < len(b):
        lo, hi = max(a[i][0], b[j][0]), min(a[i][1], b[j][1])
        if hi > lo:
            overlap.append((lo, hi))
        end_a, end_b = a[i][1], b[j][1]
        i += end_a <= end_b
        j += end_b <= end_a
    return [(lo, hi) for lo, hi in _union(overlap) if hi - lo >= minimum - 1e-8]


def _bands(wave, sr):
    values = np.asarray(wave, dtype=np.float64)
    if values.ndim == 2:
        values = values.mean(axis=1)
    if values.ndim != 1 or not np.isfinite(values).all():
        raise ValueError("Expected finite audio samples")
    if sr != RATE:
        d = math.gcd(sr, RATE)
        values = resample_poly(values, RATE // d, sr // d)
    return np.array([sosfiltfilt(f, values) for f in FILTERS])


def analyze_window(waves, sr, origin):
    if (
        len(waves) != 5
        or not isinstance(sr, int)
        or not RATE <= sr <= 192000
        or not math.isfinite(origin)
        or origin < 0
    ):
        raise ValueError(
            "Need the common input and four synchronized separator outputs"
        )
    if (
        not len(waves[0])
        or waves[0].ndim not in (1, 2)
        or (waves[0].ndim == 2 and waves[0].shape[1] not in (1, 2))
        or any(w.shape != waves[0].shape for w in waves)
    ):
        raise ValueError("Separator time bases differ")
    if len(waves[0]) < sr * 1.5:
        return []
    signals = np.stack([_bands(w, sr) for w in waves])
    floor = np.maximum(1e-5, 0.10 * np.sqrt(np.mean(signals[0] ** 2, axis=1)))
    hits = []
    for start in range(RATE // 2, signals.shape[2] - RATE + 1, RATE // 10):
        frame = signals[:, :, start : start + RATE // 2]
        energy = np.sqrt(np.mean(frame**2, axis=2))
        if np.any(energy[0] < floor) or np.any(energy[1:] < 0.08 * energy[0]):
            hits.append(False)
            continue
        centered = frame[1:] - frame[1:].mean(axis=2, keepdims=True)
        normed = centered / np.maximum(
            np.linalg.norm(centered, axis=2, keepdims=True), 1e-15
        )

        def corr(i, j):
            return np.abs(np.sum(normed[i] * normed[j], axis=1))

        crossed1, crossed2 = corr(0, 3), corr(1, 2)
        ok = (
            (np.maximum(corr(0, 1), corr(2, 3)) < 0.75)
            & (np.minimum(crossed1, crossed2) >= 0.55)
            & (crossed1 + crossed2 - corr(0, 2) - corr(1, 3) >= 0.30)
        )
        hits.append(bool(ok.all()))
    changes = np.flatnonzero(np.diff(np.array([False, *hits, False], dtype=int)))
    return [
        (origin + 0.5 + i / 10, origin + 1.0 + (j - 1) / 10)
        for i, j in zip(changes[::2], changes[1::2])
        if j - i >= 3
    ]
