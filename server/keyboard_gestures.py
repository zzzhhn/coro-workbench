"""Local attacks on ringing keys, independent of the periodic bass tracker.

Keep the observed clock, dynamics and register. A low key is allowed to
precede a bass estimate or rearticulate a pedal, not supplant a different
bass line. Voicing decisions belong to the score writer.
"""

from __future__ import annotations

import numpy as np

from .backing_spectrum import BASE, FPS, TOP

VERSION = 'keyboard-gestures-1'


def measure(spectra, grid, beats, check):
    piano = spectra.get('piano')
    if (
        piano is None
        or beats < 4
        or not 50 <= grid['bpm'] <= 165
        or not np.isfinite(grid['offsetSeconds'])
        or len(piano) < FPS
        or piano.shape != (len(piano), TOP - BASE + 1)
        or not np.isfinite(piano).all()
    ):
        return {}
    step = 30 / grid['bpm'] * FPS
    first = grid['offsetSeconds'] * FPS
    level = float(np.percentile(piano.max(axis=1), 95))
    if level < 0.25 or step < 5:
        return {}
    floor = max(0.12, 0.025 * level)
    gestures = {}
    others = [p for key, p in spectra.items() if key != 'piano']
    # Prevent a bass partial from becoming a new upper voice. Retain a
    # separately attacked key if it rises above that harmonic's decay.
    clean = piano.copy()
    for distance, share in [(12, 0.4), (19, 0.35), (24, 0.25), (28, 0.18), (31, 0.17)]:
        clean[:, distance:] -= share * piano[:, :-distance]
    np.maximum(clean, 0, out=clean)
    radius = max(2, round(0.32 * step))
    for bar in range(0, beats - 3, 4):
        if not bar % 32:
            check()
        cells = []
        for i in range(8):
            at = first + (2 * bar + i) * step
            m = round(at)
            a, b = round(at + 0.12 * step), round(at + 0.94 * step)
            if m - radius < 3 or b > len(piano) or a >= b:
                cells.append([])
                continue
            zone = clean[a:b]
            body = zone.mean(axis=0)
            top = float(body.max())
            rest = max((s[a:b].mean(axis=0).max() for s in others if b <= len(s)), default=0.0)
            if top < max(2 * floor, 0.6 * rest):
                cells.append([])
                continue
            # Attack detection uses the uncapped physical key. The local
            # maximum on its own is insufficient: require a sounding body,
            # two consecutive frames and no equally loud ringing tail.
            prior = np.median(piano[m - radius - 3 : m - radius], axis=0)
            test = piano[m - radius : m + radius + 2]
            clarity = np.median(piano[a:b], axis=0)
            threshold = np.maximum.reduce([2.1 * prior, 0.33 * clarity, np.full_like(prior, 1.8 * floor)])
            attacks = (test[1:] >= threshold) & (test[:-1] >= threshold)
            support = (zone > max(0.055 * top, 0.5 * floor)).sum(axis=0)
            pitches = []
            for h in np.argsort(-body):
                if body[h] < max(0.08 * top, floor) or len(pitches) >= 8:
                    break
                if support[h] < 0.44 * (b - a):
                    continue
                start = None
                if attacks[:, h].any() and clarity[h] >= floor:
                    edge = m - radius + int(np.argmax(attacks[:, h]))
                    start = round(1000 * edge / FPS)
                pitches.append([int(h) + BASE, round(100 * float(body[h]) / top), start])
            cells.append(pitches)
        if sum(len(cell) >= 2 for cell in cells) >= 2:
            gestures[bar] = dict(version=VERSION, keys=cells)
    return gestures
