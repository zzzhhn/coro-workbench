"""Recognize rhythmically spoken attacks without fitting speech to a scale.

GAME always supplies a pitch. Treat it as a reversible proposal: only a run of
independent, moving vowel nuclei may override its *delivery*. Neither low
confidence nor disagreement between singers suffices. Time here is the source
audio clock, never the snapped notation clock.
"""
from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass

import numpy as np

VERSION = 'spoken-contours-4'


@dataclass(frozen=True)
class _Nucleus:
    start: float
    end: float
    center: float
    motion: float
    locked: float
    moving: bool
    inflected: bool


def _settled_core(y, hop):
    """A short held vowel followed by a bend is a pitch target, too.

    Look for a plateau covering a substantial fraction of this nucleus.
    Its absolute register and intonation relative to a scale do not matter.
    """
    size = max(int(np.ceil(.09 / hop - 1e-6)), int(np.ceil(.4 * len(y))))
    if size > len(y):
        return False
    windows = np.lib.stride_tricks.sliding_window_view(y, size)
    return bool(np.any(np.ptp(windows, axis=1) <= .4))


def _nuclei(times, pitches, voiced, hop):
    """Do not join a breath, a pitch-tracker octave jump or two registers."""
    frames = np.flatnonzero(voiced)
    breaks = (np.diff(times[frames]) > 2.1 * hop) | (np.abs(np.diff(pitches[frames])) > 1.55)
    for idx in np.split(frames, np.flatnonzero(breaks) + 1):
        if len(idx) < 4 or len(idx) * hop < .069:
            continue
        at, until = float(times[idx[0]]), float(times[idx[-1]] + hop)
        y = pitches[idx]
        # Stable at *any* pitch (including off-key singing) is a reason to abstain.
        y = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(y, 1, mode='edge'), 3), axis=1)
        left = longest = 0
        for right in range(len(y)):
            while np.ptp(y[left:right+1]) > .55:
                left += 1
            longest = max(longest, right + 1 - left)
        drift = float(y[-3:].mean() - y[:3].mean())
        spread = float(np.ptp(np.percentile(y, [10, 90])))
        locked = longest * hop
        bends = (until - at <= .65 and spread >= 1.45 and abs(drift) >= 1.25
                 and locked < .125 and longest < .65 * len(y) and not _settled_core(y, hop))
        # A continuous fall can span multiple word gates. It isn't evidence
        # for inserting missing count-in notes on a regular pulse.
        moving = bends and until - at <= .38
        inflected = bends and abs(drift) >= 1.9 and spread >= 1.8
        yield _Nucleus(at, until, float(y.mean()), drift, locked, moving, inflected)


def _rapid_inflections(nuclei, timing, attack=None):
    """Find a sweep and a separate emphatic syllable in a dense run.

    Test for independent articulation in the original contour, before looking
    at the note gates. Two gates on the same slide are never two attacks.
    A short intervening syllable is allowed, but is not labelled by proximity.
    """
    onsets = sorted({row['sourceStartSeconds'] for row in timing})
    previous = None
    for current in nuclei:
        if not current.inflected:
            if current.end - current.start >= .125:
                previous = None
            continue
        first, previous = previous, current
        if first is None or abs(first.center - current.center) > 7:
            continue
        if not .045 <= current.start - first.end <= .4:
            continue
        # Require a large, sustained change of register in one of the two
        # vowels. A sequence of quick bends on a sung line is common.
        sweep = max((first, current), key=lambda v: abs(v.motion))
        if abs(sweep.motion) < 4 or sweep.end - sweep.start < .2:
            continue
        if attack and not any(attack(current.start - i*.01) for i in range(9)):
            continue
        starts = onsets[bisect_left(onsets, first.start-.08):bisect_left(onsets, current.end)]
        if (len(starts) >= 3 and starts[0] < first.end and starts[-1] >= current.start-.08
                and np.median(np.diff(starts)) <= .25):
            yield first, current


def _rapid_events(pairs, timing, times, voiced):
    """A short vowel can be surrounded by unvoiced consonants in a long gate.

    Count the supported frames inside the event, not the length of the gate.
    Require a majority at the same register and avoid absorbing a held answer.
    """
    vowels = sorted({v for pair in pairs for v in pair}, key=lambda v: v.start)
    if not vowels:
        return
    ends = [v.end for v in vowels]
    for row in timing:
        start, end = row['sourceStartSeconds'], row['sourceEndSeconds']
        if end-start > .55:
            continue
        index = bisect_left(ends, start+.059)
        if index == len(vowels) or vowels[index].start >= end:
            continue
        vowel = vowels[index]
        lo, hi = max(start, vowel.start), min(end, vowel.end)
        if hi-lo < .059 or lo-start > .1:
            continue
        a, b, c, d = np.searchsorted(times, [start, lo, hi, end])
        if np.count_nonzero(voiced[b:c]) >= .75 * max(1, np.count_nonzero(voiced[a:d])):
            yield row['noteId'], vowel, lo


def _clusters(items):
    # Interleaved high samples must neither count as speech nor break a count-in
    # in a different register. A settled vowel in this register breaks the run.
    run = []
    for item in items:
        if not item.moving:
            if run and abs(item.center - run[-1].center) <= 7:
                run = []
            continue
        if run and (item.start - run[-1].start > .75 or abs(item.center - run[-1].center) > 7):
            run = []
        run.append(item)
        if len(run) < 3:
            continue
        a, b, c = run[-3:]
        gaps = (b.start - a.start, c.start - b.start)
        # Require a rhythmic group with new articulation, not a portamento
        # split by the note model into several notes.
        if (min(gaps) >= .10 and max(gaps) <= 1.8 * min(gaps)
                and max(b.start - a.end, c.start - b.end) >= .045):
            yield a, b, c


def _missing(groups, anchors, timing, grid, attack):
    """Only extend a regular pulse across independently heard syllables.

    Require four measured vowels, two existing onsets on the score grid and
    an independent energy attack. Never fill a silent beat by extrapolation.
    """
    beat, origin = 60 / grid['bpm'], grid['offsetSeconds']
    previous = None
    for group in groups:
        if previous is not None and previous[1:] == group[:2]:
            a, b, c, d = previous[0], *group
            if all('scoreStartSeconds' in anchors.get(v, {}) for v in (a, b)):
                first = anchors[a]['scoreStartSeconds']
                step = (anchors[b]['scoreStartSeconds'] - first) / beat
                pulse = round(step * 2) / 2
                tolerance = min(.095, pulse * beat * .2)
                if (.5 <= pulse <= 2 and abs(step - pulse) < .01 and
                        all(abs(v.start - first - j * pulse * beat) <= tolerance
                            for j, v in enumerate((a, b, c, d)))):
                    for j, v in ((2, c), (3, d)):
                        if v in anchors or not any(attack(v.start - i*.01) for i in range(9)):
                            continue
                        start = first + j * pulse * beat
                        length = min(pulse * .75, max(.25, round((v.end-v.start) / beat * 4) / 4))
                        if start < origin or any(
                            (row['scoreStartSeconds'] < start + beat*length - 1e-6
                             and row['scoreEndSeconds'] > start + 1e-6) or
                            (row['sourceStartSeconds'] < v.end and row['sourceEndSeconds'] > v.start)
                            for row in timing):
                            continue
                        yield v, start, length
        previous = group


def infer_delivery(timing, times, pitches, voiced, grid=None, attack=None):
    """Measure full contours before intersecting them with score events."""
    audit = {'version': VERSION, 'spoken': 0, 'recovered': 0, 'notes': [], 'unmatchedNucleiSeconds': []}
    if not timing or len(times) < 4:
        return audit
    hop = float(np.median(np.diff(times)))
    if not .004 <= hop <= .021 or not np.all(np.diff(times) > 0):
        return audit
    # Re-segmenting a glide by model gates would manufacture separate vowels.
    nuclei = list(_nuclei(times, pitches, voiced, hop))
    groups = list(_clusters(nuclei))
    candidates = sorted({v for group in groups for v in group}, key=lambda v: v.start)
    starts = [v.start for v in candidates]
    matched = {}
    for row in timing:
        start, end = row['sourceStartSeconds'], row['sourceEndSeconds']
        first = bisect_left(starts, start - .1)
        if end - start > .55 or first == len(starts) or starts[first] >= end:
            continue
        lo, hi = np.searchsorted(times, [start, end])
        body = max(_nuclei(times[lo:hi], pitches[lo:hi], voiced[lo:hi], hop),
                   key=lambda v: v.end-v.start, default=None)
        if not body or body.locked >= .125:
            continue
        for vowel in candidates[first:bisect_left(starts, end)]:
            overlap = min(body.end, vowel.end) - max(body.start, vowel.start)
            if (overlap >= .6 * (body.end - body.start) and abs(body.center - vowel.center) <= 2
                    and abs(body.start - vowel.start) < .10):
                audit['notes'].append({'noteId': row['noteId'], 'startSeconds': round(vowel.start, 4),
                    'driftSemitones': round(vowel.motion, 2), 'stableMs': round(1000 * vowel.locked)})
                matched.setdefault(vowel, row)
                break
    pairs = list(_rapid_inflections(nuclei, timing, attack))
    known = {note['noteId'] for note in audit['notes']}
    gates = {}
    for key, vowel, at in _rapid_events(pairs, timing, times, voiced):
        # The vowel is accounted for. A gate *inside* it must not become
        # a new pulse anchor for reconstructing a missing count-in.
        matched.setdefault(vowel, {})
        if key not in known:
            gates.setdefault(vowel, []).append(key)
            audit['notes'].append({'noteId': key, 'startSeconds': round(at, 4),
                'driftSemitones': round(vowel.motion, 2), 'stableMs': round(1000 * vowel.locked),
                'reason': 'rapid-inflections'})
            known.add(key)
    # Keep the *observed* two attacks together. Counting separated note
    # gates later would turn one long pitch bend into several syllables.
    connected = [[gates[a], gates[b]] for a, b in pairs if a in gates and b in gates]
    if connected:
        audit['rapidPairs'] = connected
    if grid and attack:
        for vowel, start, length in _missing(groups, matched, timing, grid, attack):
            matched[vowel] = {'scoreStartSeconds': start}
            audit['notes'].append({'noteId': f'spoken-{round(vowel.start * 1000)}',
                'startSeconds': round(vowel.start, 4), 'endSeconds': round(vowel.end, 4),
                'driftSemitones': round(vowel.motion, 2), 'stableMs': round(1000 * vowel.locked),
                'recovered': True, 'center': round(vowel.center), 'start': start, 'beats': length})
            audit['recovered'] += 1
    audit['notes'].sort(key=lambda row: row['startSeconds'])
    audit['spoken'] = len(audit['notes'])
    audit['unmatchedNucleiSeconds'] = [round(n.start, 2) for n in candidates if n not in matched]
    return audit


def apply_delivery(notes, timing, audit, grid):
    """Project the decision into both representations, preserving raw GAME ids."""
    by_id = {note['id']: note for note in notes}
    spb, origin = 60 / grid['bpm'], grid['offsetSeconds']
    for row in audit['notes']:
        key = row['noteId']
        if not row.get('recovered'):
            by_id[key]['vocalDelivery'] = 'spoken'
            continue
        notes.append(dict(id=key, start=round((row['start']-origin)/spb, 7), duration=row['beats'],
                          midi=max(0, min(127, row['center'])), velocity=.7, origin='transcribed',
                          vocalDelivery='spoken'))
        timing.append(dict(noteId=key, sourceIds=[], wordId=None,
                           sourceStartSeconds=row['startSeconds'], sourceEndSeconds=row['endSeconds'],
                           scoreStartSeconds=row['start'], scoreEndSeconds=row['start']+row['beats']*spb,
                           vocalPhaseCorrectionSeconds=0., consonantGapCandidate=False,
                           fallback=False, recoveredFrom='spoken-contour'))
    if audit['recovered']:
        timing.sort(key=lambda t: t['scoreStartSeconds'])
        notes.sort(key=lambda n: n['start'])
