"""Offline listening candidates for an octave opening over a repeated low hook.

A loud lower double can keep a monophonic decoder on the same pitch through
a change of register. Use mixture-referenced partials, a change from the
preceding vowel and a separately decoded *phrase*. Even these clues cannot
distinguish doubled voices from all changes of timbre. Never edit the score,
change singer identity or transfer listener approval via this probe.
"""
from __future__ import annotations

import math
from itertools import groupby
from pathlib import Path

import numpy as np
import soundfile as sf

from .vocal_octave import _spectral_frames, _TUNING, _WINDOW_SECONDS

VERSION = 'register-review-1'


def _events(notes):
    result = []
    for n in notes:
        a, b, p = n['start'], n['end'], n['midi']
        if not (all(type(x) in (int, float) and math.isfinite(x) for x in (a, b, p))
                and 0 <= a < b and 0 <= p <= 127 and p == int(p)):
            raise ValueError('Expected finite event times in seconds and integer MIDI pitches')
        result.append((a, b, int(p)))
    return sorted(result)


def _windows(events, beat, offset):
    """Consecutive attacks, then at least two beats on the same pitch."""
    for i in range(1, len(events)):
        a, b, p = events[i]
        prev, stop, pitch = events[i - 1]
        if pitch != p or a - stop > beat / 3 or a - prev > 1.6 * beat:
            continue
        end = b
        for start, release, midi in events[i + 1:]:
            if midi != p or start - end > .2 * beat:
                break
            end = max(end, release)
        if end - a < 2 * beat:
            continue
        # Match a pickup by attack spacing *and* interval. A coincidental
        # octave elsewhere in the song is not a vote for this particular line.
        pickup = tuple((round(4 * (a - t) / beat), m - p)
                       for t, _, m in events[max(0, i - 12):i] if 0 < a - t <= 2.75 * beat)
        if len(pickup) < 2:
            continue
        grid = offset + round((a - offset) * 2 / beat) * beat / 2
        yield a, grid, end, p, pickup


def _phase_lock(vocal, anchor, beat, f0):
    # Harmonics of a stationary or smoothly bent single source share phase motion
    # even when its timbre changes. High coherence is reason to abstain.
    rate = vocal.samplerate
    length = round(rate * .080)
    count = round(rate * beat * 2)
    vocal.seek(round(anchor * rate))
    buf = vocal.read(count, dtype='float32', always_2d=True)
    stride = round(rate * .025)
    if len(buf) < length:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(buf, length, axis=0)[::stride]
    cycles = np.arange(length) * (-2j * np.pi * f0 / rate)
    windows = np.hanning(length) * np.exp(np.arange(1, 3)[:, None] * cycles)
    partials = np.einsum('ijk,hk->ijh', frames, windows) * (4 / length)
    base, upper = partials[..., 0], partials[..., 1]
    usable = (abs(base) > .08 * abs(upper)) & (abs(upper) > .1 * np.max(abs(upper)))
    difference = base**2 * upper.conj()
    valid = np.sum(usable, axis=0)
    unit = difference / np.maximum(abs(difference), 1e-16)
    coh = abs(np.sum(unit * usable, axis=0)) / np.maximum(valid, 1)
    reliable = valid >= .4 * len(frames)
    return float(np.max(coh[reliable])) if np.any(reliable) else None


def _measure(vocal, mixture, anchor, beat, pitch):
    f0 = 440 * 2 ** ((pitch - 69) / 12)
    if f0 < 65 or f0 * 8.4 + 47 >= vocal.samplerate / 2:
        return None
    # Leave a gap at the consonant. Energy is measured against the residual
    # of the original mix, so loud keyboard partials alone do not count.
    times = anchor + np.r_[np.arange(-16, -2), np.arange(1, 32)] * beat / 16
    rows = _spectral_frames(vocal, mixture, times, f0, _WINDOW_SECONDS, _TUNING)
    if rows is None:
        return None
    _, upper, odd, lower, ownership, _, _, _, peak = rows
    attack, held = slice(None, 14), slice(14, None)
    db = 20 * np.log10(np.maximum(peak, 1e-9))
    change = np.median(lower[attack]) - np.median(lower[held])
    lift = np.median(db[held]) - np.median(db[attack])
    # A later rise can dominate the two-beat median for several preceding
    # syllables. The proposed attack must already have turned the corner.
    early = slice(14, 20)
    early_change = np.median(lower[attack]) - np.median(lower[early])
    coverage = np.mean(upper[held])
    if (coverage < .78 or np.median(ownership[attack]) < 6
            or np.median(lower[attack]) < -5 or np.median(lower[held]) > -3
            or early_change < 2 or change < 5 or lift < 3 or np.median(db[held]) < -56):
        return None
    lock = _phase_lock(vocal, anchor, beat, f0)
    if lock is None or lock >= .88:
        return None
    return {'phaseLock': round(lock, 3), 'upperCoverage': round(float(coverage), 3),
            'balanceChangeDb': round(float(change), 2), 'upperLiftDb': round(float(lift), 2),
            'lowerOddDb': round(float(np.median(odd[held])), 2)}


def _same_pickup(left, right):
    # A double can mask a syllable on one read. Match a timed subsequence
    # without allowing one attack to explain multiple notes of the other.
    short, long = sorted((left, right), key=len)
    if abs(short[0][0] - long[0][0]) > 2 or abs(short[-1][0] - long[-1][0]) > 1:
        return False
    if len(short) == 2:
        # Only the bookends are known. It takes a fuller observation to
        # recover this pattern and a direct upper read to use the sparse one.
        return (len(long) >= 3 and abs(short[0][1] - long[0][1]) <= 1
                and abs(short[-1][1] - long[-1][1]) <= 1)
    cursor, matched = 0, 0
    for time, interval in short:
        for j in range(cursor, len(long)):
            t, p = long[j]
            if abs(time - t) <= 1 and abs(interval - p) <= 1:
                matched += 1
                cursor = j + 1
                break
    return matched >= max(3, .75 * len(short)) and matched >= .6 * len(long)


def _coverage(events, start, end, pitch):
    """Fraction of a window, counting duplicate/overlapping notes once."""
    cursor, seconds = start, 0.
    for a, b, p in events:
        if a >= end:
            break
        if p == pitch:
            seconds += max(0., min(b, end) - max(cursor, a))
            cursor = max(cursor, b)
    return seconds / (end - start)


def branch_agreement(events, branches, *, bpm, offset_seconds, meter):
    """Which branch reproduces more of the *mixed decoder* in each measure?

    This is a listening index, not a lead detector. In particular, the mixed
    line can be a sample, a response or the lower part of an octave. A tie,
    a single sustain or insufficient coverage leaves the branch unspecified.
    Branch indices refer to the caller's order, never to a singer.
    """
    if (not isinstance(meter, (list, tuple)) or len(meter) != 2
            or any(type(v) is not int or v <= 0 for v in meter)
            or type(bpm) not in (int, float) or not 20 <= bpm <= 360
            or type(offset_seconds) not in (int, float) or not math.isfinite(offset_seconds)):
        raise ValueError('Expected a valid meter, BPM and recording offset')
    if len(branches) != 2:
        raise ValueError('Expected a pair of branch readings')
    length = 60 / bpm * 4 * meter[0] / meter[1]
    tracks = [_events(x) for x in branches]
    bars = {}
    prior_end = 0.
    for a, group in groupby(_events(events), key=lambda row: row[0]):
        simultaneous = list(group)
        b = max(t for _, t, _ in simultaneous)
        pitches = {pitch for _, _, pitch in simultaneous}
        # One attack votes in one bar only. Avoid double-counting decoder
        # overlaps and never manufacture attacks at the bar line.
        bar = math.floor((a - offset_seconds) / length + 1e-9) + 1
        begin = max(prior_end, a)
        prior_end = max(prior_end, b)
        if begin >= b or bar < 1:
            continue
        vote = None
        if len(pitches) == 1:
            pitch, = pitches
            hits = [_coverage(t, begin, b, pitch) for t in tracks]
            vote = next((i for i in (0, 1) if hits[i] >= .6 and hits[1 - i] < .25), None)
        bars.setdefault(bar, []).append((vote, min(.5, b - begin)))
    result = []
    for bar, entries in bars.items():
        # Cap a held vowel at half a second. Shared and missing notes count
        # in the denominator but cannot vote for either side.
        total = sum(w for _, w in entries)
        votes = [[w for j, w in entries if i == j] for i in (0, 1)]
        a, b = map(sum, votes)
        side = 0 if a > b else 1
        decisive = (len(votes[side]) >= 2 and max(a, b) >= .35
                    and abs(a - b) >= .35 * total)
        result.append({'measure': bar, 'attacks': len(entries),
                       'exclusiveAttacks': [len(v) for v in votes],
                       'closerBranch': side if decisive else None})
    return result


def register_candidates(events, branches, *, vocal_path: Path, mixture_path: Path,
                        bpm: float, offset_seconds: float) -> list[dict]:
    """Read aligned vocals and mix. Return review-only proposals in source time.

    `events` is the combined vocal read. `branches` are independent decodes
    of the same take's stems; their ordering and names have no musical role.
    A repeat must pass its own spectral checks even if the other take passed.
    """
    if not (type(bpm) in (int, float) and 20 <= bpm <= 360
            and type(offset_seconds) in (int, float) and math.isfinite(offset_seconds)):
        raise ValueError('Expected tempo from 20 to 360 BPM and finite offset')
    beat = 60 / bpm
    # Canonical order of the event lists, never the separator's role labels.
    tracks = sorted(_events(b) for b in branches)
    if not tracks:
        return []
    possible = []
    with sf.SoundFile(vocal_path) as vocal, sf.SoundFile(mixture_path) as mix:
        if (vocal.samplerate, vocal.frames, vocal.channels) != (mix.samplerate, mix.frames, mix.channels):
            raise ValueError('Vocals and mix must share the same recording clock and channels')
        for a, grid, end, p, pickup in _windows(_events(events), beat, offset_seconds):
            if end > vocal.frames / vocal.samplerate + .01 or grid < beat:
                continue
            evidence = _measure(vocal, mix, grid, beat, p)
            if not evidence:
                continue
            stop = grid + 2 * beat
            readings = [(_coverage(track, grid, stop, p + 12),
                         _coverage(track, grid - beat, grid, p + 12)) for track in tracks]
            upper = max(now for now, _ in readings)
            before = max(prev for _, prev in readings)
            possible.append((grid, p, pickup, upper, {
                'detectedSeconds': round(a, 5), 'startSeconds': round(grid, 5),
                'endSeconds': round(stop, 5), 'lowerRunEndSeconds': round(end, 5),
                'preRollSeconds': round(grid - beat, 5), 'priorOctaveCoverage': round(before, 3),
                'lowerMidi': p, 'upperMidi': p + 12,
                'branches': [{'coverage': round(now, 3), 'priorCoverage': round(prev, 3)}
                             for now, prev in readings],
                'possibleContinuation': any(now >= .5 and prev >= .5 for now, prev in readings),
                'branchOctaveCoverage': round(upper, 3), **evidence,
            }))
    result = []
    for grid, p, pickup, upper, row in possible:
        matches = [(g, support) for g, pitch, other, support, _ in possible
                   if p == pitch and abs(g - grid) > 2 * beat and _same_pickup(pickup, other)]
        if not matches or (len(pickup) == 2 and upper < .5):
            continue
        if upper < .5 and not any(support >= .5 for _, support in matches):
            continue
        result.append({**row, 'support': 'local' if upper >= .5 else 'repeat',
                       'repeatSeconds': [round(t, 5) for t, _ in matches],
                       'directRepeatSeconds': [round(t, 5) for t, strength in matches if strength >= .5]})
    return result
