"""Recover a voiced interjection which produced no note gates in either decode.

An empty staff alone says nothing. Require a separate attack and release, a
continuously moving vowel on both clocks and harmonic peaks moving with it.
Store the centre only for correction. No pitched note or text is inferred.
"""

from __future__ import annotations

from bisect import bisect_right

import numpy as np

from .backing_spectrum import BASE, FPS, pitch_at
from .vocal_delivery import _nuclei, apply_delivery


def _witness(cue, time, pitch, combined, peaks, quiet):
    a, b = cue.start, cue.end
    lo, i, j, hi = np.searchsorted(time, [a - 0.1, a, b - 1e-6, b + 0.1])
    # A scoop, bend or portamento continuous with a neighbour is not a new word.
    if not all(np.any(edge[:-1] & edge[1:]) for edge in (quiet[lo:i], quiet[j:hi])):
        return False
    same = np.abs(pitch[i:j] - combined[i:j]) <= 0.6
    if same.mean() < 0.8 or not same[:4].any() or not same[-4:].any():
        return False
    # For every 40 ms frame follow the moving fundamental, not the mean
    # pitch. A single sliding peak also occurs on whistles and drum decays.
    frames = np.arange(max(0, int(np.ceil(a * FPS))), min(len(peaks), int(np.ceil(b * FPS))))
    if len(frames) < 5:
        return False
    contour = np.interp(frames / FPS, time[i:j], pitch[i:j])
    hits = fundamentals = 0
    for f, midi in zip(frames, contour):
        if not np.isfinite(midi):
            continue
        spec = peaks[f]
        floor = max(0.025, 0.05 * float(np.max(spec)))
        center = round(midi) - BASE
        partials = [
            1 <= k < len(spec) - 1 and np.max(spec[k - 1 : k + 2]) >= floor
            for k in (center, center + 12, center + 19, center + 24)
        ]
        if sum(partials) >= 2:
            hits += 1
            fundamentals += int(partials[0])
    # A track an octave too low can match the second and fourth harmonics
    # through an entire word. Demand independent support at the actual F0.
    return hits >= 0.6 * len(frames) and fundamentals >= 0.5 * len(frames)


def recover_calls(notes, timing, grid, isolated, mixed, peaks, witnesses):
    """Insert only into a real gap in both source time and written time."""
    if not isolated or not mixed or peaks is None or len(notes) < 2:
        return notes, timing, []
    if len(notes) != len(timing) or any(n['id'] != t['noteId'] for n, t in zip(notes, timing)):
        return notes, timing, []
    time = isolated['time']
    if len(time) < 4:
        return notes, timing, []
    hop = float(np.median(np.diff(time)))
    if not 0.004 <= hop <= 0.021:
        return notes, timing, []
    pitch, combined = (pitch_at(c, time) for c in (isolated, mixed))
    quiet = ~np.isfinite(pitch) & ~np.isfinite(combined)
    active = np.isfinite(pitch) & (isolated['activation'] >= 0.65)
    candidates = [
        v
        for v in _nuclei(time, pitch, active, hop)
        if v.inflected and abs(v.motion) >= 3 and v.end - v.start >= 0.2
    ]
    if not candidates:
        return notes, timing, []
    # Inspect *before* and after selection. A withheld melody note or an
    # existing backing entry is not a missing call.
    busy = sorted((t['sourceStartSeconds'], t['sourceEndSeconds']) for t in [*timing, *witnesses])
    ends = np.maximum.accumulate([b for _, b in busy])
    starts = [a for a, _ in busy]
    onsets = [t['sourceStartSeconds'] for t in timing]
    if onsets != sorted(onsets) or not all(np.isfinite(a) and np.isfinite(b) and a <= b for a, b in busy):
        return notes, timing, []
    if not grid['bpm'] > 0 or not np.isfinite([grid['bpm'], grid['offsetSeconds']]).all():
        return notes, timing, []
    beat, origin = 60 / grid['bpm'], grid['offsetSeconds']
    found = []
    for v in candidates:
        a, b = v.start, v.end
        k = bisect_right(onsets, a)
        if not 0 < k < len(notes):
            continue
        left, right = notes[k - 1 : k + 1]
        if (
            left.get('slurTo')
            or left.get('tieTo')
            or any(n.get('origin') != 'transcribed' or n.get('lyric') for n in (left, right))
            or any(t.get('fallback') is not False for t in timing[k - 1 : k + 1])
        ):
            continue
        if (
            a - timing[k - 1]['sourceEndSeconds'] > beat
            or onsets[k] - b > beat
            or ends[bisect_right(starts, b) - 1] > a
        ):
            continue
        if not _witness(v, time, pitch, combined, peaks, quiet):
            continue
        at = round((a - origin) / beat * 4) / 4
        length = round((b - a) / beat * 4) / 4
        start = origin + at * beat
        if (
            length <= 0
            or at < 0
            or at < left['start'] + left['duration'] - 1e-6
            or at + length > right['start'] + 1e-6
            or abs(start - a) > 0.08
            or abs(start + length * beat - b) > 0.10
        ):
            continue
        if found and start < found[-1]['start'] + found[-1]['beats'] * beat - 1e-6:
            continue
        key = f'spoken-{round(a * 1000)}'
        if any(n['id'] == key for n in notes):
            continue
        found.append(
            dict(
                noteId=key,
                recovered=True,
                startSeconds=round(a, 4),
                endSeconds=round(b, 4),
                start=start,
                beats=length,
                center=round(v.center),
                stableMs=round(v.locked * 1000),
                driftSemitones=round(v.motion, 2),
                reason='isolated-inflection',
            )
        )
    if not found:
        return notes, timing, []
    revised, clock = notes.copy(), timing.copy()
    apply_delivery(revised, clock, dict(notes=found, recovered=len(found)), grid)
    return revised, clock, found
