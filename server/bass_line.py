"""Estimate one playable bass line from a separated low-frequency stem.

The estimator watches cycles, not just the tallest spectral peak. A bright
second harmonic and a stopped note must not turn into two sustained basses.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from scipy.fft import irfft, rfft
from scipy.ndimage import maximum_filter1d, median_filter
from scipy.signal import butter, find_peaks, sosfiltfilt

from .stem_signal import frame_db, samples

RATE = 4000
HOP = RATE // 100
WINDOW = 14 * HOP
VERSION = 'periodic-bass-1'


def _cycles(x, check):
    """McLeod-style normalized autocorrelation, interpolated near the first good period."""
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, WINDOW // 2), WINDOW)[::HOP]
    contour = np.zeros((len(frames), 2))
    lags = np.arange(15, 165)
    for start in range(0, len(frames), 384):
        check()
        chunk = frames[start:start + 384]
        energy = np.pad(np.cumsum(chunk ** 2, axis=1), ((0, 0), (1, 0)))
        spectrum = rfft(chunk, 2 * WINDOW, axis=1)
        corr = irfft(abs(spectrum) ** 2, axis=1)[:, lags]
        norm = energy[:, WINDOW-lags] + energy[:, -1:] - energy[:, lags]
        ns = 2 * corr / np.maximum(norm, 1.e-9)
        local = (ns[:, 1:-1] > ns[:, :-2]) & (ns[:, 1:-1] >= ns[:, 2:])
        peaks = np.where(local, ns[:, 1:-1], 0)
        # Later submultiples are often as strong. Prefer the shortest genuine
        # period, but require strong agreement before taking the upper octave.
        best = np.argmax(peaks >= np.max(peaks, axis=1, keepdims=True) * .92, axis=1) + 1
        row = np.arange(len(chunk))
        left, mid, right = (ns[row, best+i] for i in (-1, 0, 1))
        frac = .5 * (left-right) / np.minimum(-1e-6, left+right-2*mid)
        periods = lags[best] + np.clip(frac, -.5, .5)
        contour[start:start+len(chunk), 0] = 69 + 12 * np.log2(RATE / periods / 440)
        contour[start:start+len(chunk), 1] = np.where(local[row, best-1], mid, 0)
    return contour.T


def track_bass(path: Path, seconds_per_beat: float, check=lambda: None) -> tuple[list[dict], dict]:
    x = samples(path, RATE, check)
    report = dict(version=VERSION, status='insufficient', claimsInstrumentTruth=False)
    if len(x) < WINDOW:
        return [], report
    x = sosfiltfilt(butter(3, (24, 550), btype='bandpass', fs=RATE, output='sos'), x).astype('float32')
    power = frame_db(x, HOP)
    ref = float(np.percentile(power, 95))
    if ref < -65:
        return [], report
    pitch, clarity = _cycles(x, check)
    # Low basses are slower than the power meter. Use a short local maximum
    # for audibility and the longer analysis window for pitch only.
    level = maximum_filter1d(power, 3)
    floor = max(-70., ref - 26)
    audible = level > floor
    reliable = audible & (clarity[:len(level)] >= .68)
    pitch = median_filter(pitch[:len(level)], 5)
    note = np.where(reliable, np.rint(pitch), -1).astype(int)
    note = median_filter(note, 5)
    # A steep attack can separate two notes even with no intervening silence.
    envelope = maximum_filter1d(power, 4)
    rise = envelope - np.roll(envelope, 5)
    peaks = find_peaks(rise, height=6., distance=max(8, round(seconds_per_beat*20)))[0]
    attacks = {int(i+1) for i in peaks if i >= 6 and envelope[i] > ref - 17}
    boundaries = sorted({0, len(level), *attacks, *(np.flatnonzero(np.diff(note)) + 1)})
    minimum = max(7, min(12, round(seconds_per_beat * 16)))
    runs = []
    for a, b in zip(boundaries, boundaries[1:]):
        a, b = int(a), int(b)
        midi = int(note[a])
        if midi < 0:
            continue
        if runs and runs[-1][2] == midi and a - runs[-1][1] <= 6 and (
                a not in attacks or runs[-1][1] - runs[-1][0] < minimum):
            runs[-1][1] = b
        else:
            runs.append([a, b, midi])
    events = []
    for a, b, midi in runs:
        if b - a < minimum or np.median(clarity[a:b]) < .74:
            continue
        # Avoid losing a quiet onset behind the center of the pitch window.
        while a > 0 and a not in attacks and audible[a-1] and not reliable[a-1] and (
                not events or a-1 >= round(events[-1]['end']*100)):
            if a >= 5 and reliable[a-5:a].sum() == 0:
                break
            a -= 1
        peak = float(max(level[a:b]))
        velocity = np.clip(.78 + (peak - ref) / 42., .26, .95)
        events.append(dict(midi=midi, start=a / 100, end=b / 100, velocity=round(float(velocity), 3)))
    report.update(status='measured', referenceDb=round(ref, 2), notes=len(events),
                  activeSeconds=round(float(audible.sum()) / 100, 2),
                  periodicShare=round(float(reliable.sum()) / max(1, int(audible.sum())), 4))
    return events, report
