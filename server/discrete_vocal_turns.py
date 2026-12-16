"""Experimental interval splitting on dry solo-vocal GAME notes."""
from collections import namedtuple
from copy import deepcopy

import numpy as np
from scipy.ndimage import median_filter

VERSION = 'discrete-turns-1'
Plateau = namedtuple('Plateau', 'midi first last')


def _plateaus(midi, voiced, step):
    bins = np.rint(midi).astype(int)
    bins[~voiced | (abs(midi - bins) > .38)] = -1
    changes = np.flatnonzero(np.diff(bins) != 0) + 1
    boundaries = np.r_[0, changes, len(bins)]
    runs = []
    for start, stop in zip(boundaries[:-1], boundaries[1:]):
        pitch = bins[start]
        if pitch < 0:
            continue
        if runs and runs[-1].midi == pitch:
            gap = slice(runs[-1].last + 1, start)
            if ((start - runs[-1].last - 1) * step <= .050001
                    and np.all(voiced[gap]) and np.all(abs(midi[gap] - pitch) <= .65)):
                runs[-1] = Plateau(int(pitch), runs[-1].first, int(stop - 1))
                continue
        runs.append(Plateau(int(pitch), int(start), int(stop - 1)))
    return [run for run in runs if (run.last - run.first + 1) * step >= .049999]


def _classify(runs, principal, step):
    if len(runs) not in (3, 4):
        return None
    pitches = [run.midi - principal for run in runs]
    for pitch, run in zip(pitches, runs):
        if pitch and (abs(pitch) > 3 or (run.last - run.first + 1) * step > .220001):
            return None
    if len(runs) == 3 and pitches[0] == pitches[2] == 0 and pitches[1]:
        return 'upper-neighbour-return' if pitches[1] > 0 else 'lower-neighbour-return'
    if len(runs) == 4 and pitches[1] == pitches[3] == 0 and pitches[0] * pitches[2] < 0:
        return 'turn-shape'
    if len(runs) == 4 and pitches[0] == pitches[3] == 0 and pitches[1] * pitches[2] < 0:
        return 'double-neighbour-shape'
    return None


def _split(event, timestamp, midi, voiced, step, reattack_at):
    if event['end'] - event['start'] < .26 or len(timestamp) < 3:
        return None
    runs = _plateaus(midi, voiced, step)
    kind = _classify(runs, event['midi'], step)
    if not kind:
        return None
    lo, hi = runs[0].first, runs[-1].last + 1
    frames = np.flatnonzero(voiced[lo:hi])
    if (timestamp[lo] - event['start'] > .120001 or event['end'] - timestamp[hi-1] - step > .150001
            or len(frames)/(hi - lo) < .85 or np.max(np.diff(frames) - 1) * step > .020001):
        return None
    crossings = []
    for previous, following in zip(runs, runs[1:]):
        if (following.first - previous.last - 1) * step > .090001:
            return None
        threshold = (previous.midi + following.midi) / 2
        direction = 1 if following.midi > previous.midi else -1
        frames = np.flatnonzero((midi[previous.last:following.first+1] - threshold) * direction >= 0)
        if not len(frames):
            return None
        crossing = float(timestamp[previous.last + frames[0]])
        if reattack_at(crossing) or any(abs(float(word) - crossing) <= .05 for word in event.get('wordBoundaries', [])):
            return None
        crossings.append(crossing)
    timings = [event['start'], *crossings, event['end']]
    notes = [dict(id=f"{event['id']}-turn-{index}", sourceId=event['id'], midi=run.midi,
                  start=start, end=stop) for index, (run, start, stop)
             in enumerate(zip(runs, timings, timings[1:]))]
    plateaus = [dict(midi=run.midi, start=float(timestamp[run.first]),
                     end=float(timestamp[run.last] + step)) for run in runs]
    return notes, {'kind': kind, 'before': deepcopy(event), 'after': notes, 'plateaus': plateaus,
                   'crossings': crossings}


def suggest_turns(events, contour, reattack_at):
    """Return alternative intervals and evidence from GAME, audio, and automatic F0."""
    time = np.asarray(contour['time'], dtype=float)
    f0 = np.asarray(contour['f0'], dtype=float)
    if len(time) < 3 or np.any(np.diff(time) <= 0):
        raise ValueError('FCPE contour requires sorted distinct timestamps')
    step = float(np.median(np.diff(time)))
    midi = median_filter(69 + 12*np.log2(np.maximum(np.nan_to_num(f0, nan=1), 1)/440), size=3, mode='nearest')
    voiced = (np.asarray(contour['activation']) >= .65) & np.isfinite(f0) & (f0 > 0)
    notes, traces = [], []
    for event in events:
        start, stop = np.searchsorted(time, [event['start'] - 1e-7, event['end'] - 1e-7])
        result = _split(event, time[start:stop], midi[start:stop], voiced[start:stop], step, reattack_at)
        if result is None:
            notes.append(deepcopy(event))
        else:
            replacement, trace = result
            notes.extend(replacement)
            traces.append(trace)
    return notes, traces
