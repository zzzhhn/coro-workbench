"""Review possible semitone errors in a timed *backing* hypothesis.

Run with python -m server.backing_pitch_review events.json --mix song.mp3
--backing backing.wav --lead lead.wav [--shift-ms 0]. Positive shift means
the recording starts later than the stems. Supply already aligned takes.
The output is evidence for a new candidate, never an edit to the inputs.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import subprocess

import numpy as np
from scipy.fft import rfft

RATE = 12000
WINDOW = 2048
FFT = 2 * WINDOW
HOP = RATE // 50
WEIGHTS = np.hanning(WINDOW).astype(np.float32)


def _read(path: Path, stereo_side=False):
    pan = ['-af', 'pan=mono|c0=0.5*c0-0.5*c1'] if stereo_side else []
    pcm = subprocess.check_output([
        'ffmpeg', '-nostdin', '-loglevel', 'error', '-threads', '1', '-i', str(path.resolve(strict=True)),
        *pan, '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-',
    ])
    return np.frombuffer(pcm, dtype='<f4')


def _strength(samples, centres, midi):
    """Compare the fundamental and first three overtones on a local pitch grid."""
    frames = np.lib.stride_tricks.sliding_window_view(samples, WINDOW)[centres - WINDOW // 2]
    spectrum = np.abs(rfft(frames * WEIGHTS, FFT, axis=1))
    power = np.zeros((len(frames), 5))
    for i in range(5):
        hz = 440 * 2 ** ((midi + i - 2 - 69) / 12)
        for h, weight in enumerate((1, .45, .24, .14), 1):
            centre = hz * h * FFT / RATE
            width = max(1, round(centre * .022))
            region = spectrum[:, round(centre) - width:round(centre) + width + 1]
            power[:, i] += weight * region.max(axis=1)
    return power


def _support(power, column):
    candidate = power[:, column]
    margin = candidate / (power[:, 2] + .1)
    peak = candidate >= power[:, column - 1:column + 2].max(axis=1)
    return float(np.mean((margin > 1.1) & (candidate > 3) & peak)), float(np.median(margin))


def review(events, backing, side, lead, shift_seconds=0.0):
    """Only propose changes supported in the stem *and* the original side channel.

    A shared pitch or a mono source provides too little independent information.
    Never snap to the written chord or infer the identity of a singer.
    """
    shift = round(shift_seconds * RATE)
    proposals = []
    for i, event in enumerate(events):
        start, end, midi = event['start'], event['end'], event['midi']
        if (event.get('vocalDelivery') == 'spoken' or event.get('origin') == 'manual'
                or not isinstance(midi, int) or not 50 <= midi <= 81
                or not math.isfinite(start) or not math.isfinite(end) or end - start < .32):
            continue
        lo = max(round((start + .05) * RATE), WINDOW // 2 - min(shift, 0))
        hi = min(round((end - .05) * RATE), min(len(backing), len(lead), len(side) - shift) - WINDOW // 2)
        if hi - lo < 10 * HOP:
            continue
        # Bound work even on a very long vowel.
        centres = np.arange(lo, hi, max(HOP, math.ceil((hi - lo) / 240)))
        stem = _strength(backing, centres, midi)
        for column in (1, 3):
            rate, ratio = _support(stem, column)
            if rate < .6 or ratio < 1.2:
                continue
            width, relative = _support(_strength(side, centres + shift, midi), column)
            if width < .6 or relative < 1.2:
                continue
            main = _strength(lead, centres, midi)[:, column]
            if np.median(main) >= np.median(stem[:, column]) * .8:
                continue
            proposals.append({
                'event': i, 'start': start, 'end': end, 'from': midi, 'candidate': midi + column - 2,
                'backingSupport': round(rate, 3), 'sideSupport': round(width, 3),
            })
    return proposals


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('events', type=Path)
    for role in ('mix', 'backing', 'lead'):
        parser.add_argument('--' + role, type=Path, required=True)
    parser.add_argument('--shift-ms', type=float, default=0)
    args = parser.parse_args()
    raw = json.loads(args.events.read_text(encoding='utf-8'))
    print(json.dumps(review(raw['events'], _read(args.backing), _read(args.mix, True),
                            _read(args.lead), args.shift_ms / 1000), ensure_ascii=False))
