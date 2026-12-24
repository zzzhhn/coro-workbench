"""Bounded mono reads on the recording clock. Avoid loading stereo songs into memory."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly


def samples(path: Path, rate: int, check=lambda: None) -> np.ndarray:
    with sf.SoundFile(path) as file:
        ratio = math.gcd(rate, file.samplerate)
        size = math.ceil(file.frames * rate / file.samplerate)
        out = np.empty(size, dtype=np.float32)
        at = 0
        # Integer seconds keep the resampling phase continuous. A little context
        # on each side avoids inventing attacks at the block boundaries.
        guard = file.samplerate // ratio
        while at < file.frames:
            check()
            left = max(0, at - guard)
            file.seek(left)
            block = file.read(at - left + 8 * file.samplerate + guard, dtype='float32', always_2d=True)
            mixed = block.mean(axis=1)
            if block.shape[1] > 1 and np.sum(mixed ** 2) < .02 * np.sum(block[:, 0] ** 2):
                mixed = block[:, 0]  # nearly antiphase
            y = resample_poly(mixed, rate // ratio, file.samplerate // ratio)
            skip = (at - left) * rate // file.samplerate
            start = at * rate // file.samplerate
            dest = out[start:start + 8 * rate]
            dest[:] = y[skip:skip + len(dest)]
            at += 8 * file.samplerate
    if not np.isfinite(out).all():
        raise ValueError('Non-finite stem samples')
    return out


def frame_db(x, hop):
    power = np.mean(x[:len(x) // hop * hop].reshape(-1, hop) ** 2, axis=1)
    return 10 * np.log10(1e-12 + power)
