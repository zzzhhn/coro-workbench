"""Eighth-note colour changes inside a coarser chord estimate.

Keep only local peaks that persist across frames. These are observations of
accompaniment, not inferred roots, vocal notes or replacements for the bass.
"""
from __future__ import annotations

from copy import deepcopy

import numpy as np

from .backing_spectrum import BASE, FPS

VERSION = 'ensemble-colours-1'


def measure(spectra, grid, beats, check):
    if not spectra or not 50 <= grid['bpm'] <= 165:
        return []
    size = min(map(len, spectra.values()))
    if size < FPS:
        return []
    bank = sum(s[:size, 48-BASE:] for s in spectra.values())
    if not np.isfinite(bank).all():
        return []
    level = np.percentile(bank.max(axis=1), 95)
    floor = max(.45, .012*level)
    step = 30/grid['bpm']
    windows = []
    for i in range(beats*2):
        if not i % 64:
            check()
        t = grid['offsetSeconds']+i*step
        a, b = (round(FPS*(t+dt*step)) for dt in (.07, .94))
        if a < 0 or b > size or b-a < 3:
            windows.append([])
            continue
        body = bank[a:b]
        weight = body.mean(axis=0)
        peak = weight.max()
        pitches = []
        if peak >= floor:
            support = (body >= max(.09*peak, .35*floor)).sum(axis=0)
            for col in np.argsort(-weight):
                if weight[col] < .125*peak or len(pitches) == 7:
                    break
                if support[col] >= max(2, .36*len(body)):
                    pitches.append(int(col)+48)
        windows.append(pitches)
    return windows


def bind(project, windows, strokes=None, keyboard=None):
    """An edit or a moved pickup invalidates the local cue, including rests."""
    part = next((v for v in project['parts'] if v['id'] == 'bass'), None)
    if not windows or not part:
        return
    analysis = project['source']['analysis']
    grid = analysis['rhythm']
    bars = []
    for i in range(min(len(windows)//8, project['measures'])):
        a = i * 4
        pitches = windows[8*i:8*i+8]
        if not any(len(p) >= 3 for p in pitches):
            continue
        def here(x):
            return x['start'] < a+4 and x['start']+x['duration'] > a
        anchors = [{k: n[k] for k in ('id', 'start', 'duration', 'midi', 'velocity')}
                   for n in part['notes'] if here(n)]
        chords = [deepcopy(c) for c in project['chords'] if here(c)]
        if anchors or (keyboard and a in keyboard):
            entry = dict(start=a, bass=anchors, chords=chords, pitches=deepcopy(pitches))
            if strokes and a in strokes:
                entry['strum'] = deepcopy(strokes[a])
            if keyboard and a in keyboard:
                entry['piano'] = deepcopy(keyboard[a])
            bars.append(entry)
    if len(bars) >= 2:
        analysis['ensembleColours'] = dict(version=VERSION, partId=part['id'], bpm=grid['bpm'],
                                            offsetSeconds=grid['offsetSeconds'], bars=bars)
