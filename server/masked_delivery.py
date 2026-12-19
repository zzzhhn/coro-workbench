"""Reconcile an articulated, moving voice with singing on the same syllables.

The mono pitch tracker can follow a syllable then switch to a more stable
singer. Require that switch in the recording, both contours and a timed
singing observation. Never infer a second pitch from a spoken MIDI proposal.
"""
from __future__ import annotations

import numpy as np

from .backing_spectrum import pitch_at
from .storage import read_json
from .separator_stems import file_sha256


def _spans(mask, seconds):
    # All comparisons below use a 10 ms clock. Separate fragments do not add up.
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return bool(np.any(edges[1::2]-edges[::2] >= round(100*seconds)))


def _witness(pair, times, lead, mixed, backing, guides):
    """Hear the exposed attack, then a stable partner masking a moving vowel, or vice versa."""
    start, end = pair[0][0], pair[-1][1]
    i, j = np.searchsorted(times, (start, end))
    t, a, b, m = (x[i:j] for x in (times, lead, backing, mixed))
    for n in guides:
        lo, hi = n['sourceStartMs']/1000, n['sourceEndMs']/1000
        if hi <= start or lo >= end or n.get('vocalDelivery') == 'spoken':
            continue
        pitch = n['midi']
        stable = (np.abs(b-pitch) <= .6) & (t >= lo) & (t < hi)
        if not _spans(stable, .12):
            continue
        gap = np.abs(a-b)
        distinct = (gap > 1.5) & (np.abs(gap-12) > .8) & (np.abs(gap-19) > .8) & (gap < 23)
        follows = np.abs(m-a) <= .6
        covered = stable & distinct & (np.abs(m-b) <= .6)
        for exposed, masked in (pair, pair[::-1]):
            first = (t >= exposed[0]) & (t < exposed[1])
            second = (t >= masked[0]) & (t < masked[1])
            if (_spans(first & follows, .06) and _spans(second & covered, .08)
                    and np.ptp(a[second & covered]) >= 1):
                return n['id']
    return None


def resolve(notes, clock, isolated, contour, mixed, backing, guides, protected):
    """Carry only a matched delivery. Pitch, attacks, releases and ids stay intact."""
    info = isolated['details']
    observed = (info.get('vocalDelivery') or {}).get('rapidPairs', ())
    if not observed or not mixed or not backing or not guides:
        return notes, []
    alt = {n['id'] for n in isolated['notes'] if n.get('vocalDelivery') == 'spoken'}
    times = {r['noteId']: r for r in info['timing'] if not r.get('fallback')}
    original = {n['id']: n for n in notes}
    if len(original) != len(notes) or len(clock) != len(notes) or {r['noteId'] for r in clock} != original.keys():
        return notes, []
    links = {n.get(k) for n in notes for k in ('tieTo','slurTo')}

    def match(key):
        if key not in alt or key not in times:
            return None
        row = times[key]
        a, b = row['sourceStartSeconds'], row['sourceEndSeconds']
        candidates = []
        for r in clock:
            x, y = r['sourceStartSeconds'], r['sourceEndSeconds']
            if (max(abs(a-x), abs(b-y)) <= .05 and min(y,b)-max(x,a) >= .65*max(y-x,b-a)):
                candidates.append(r)
        if len(candidates) != 1 or candidates[0].get('fallback'):
            return None
        n = original[candidates[0]['noteId']]
        if (n['id'] in protected or n['id'] in links or n.get('lyric') or n.get('tieTo') or n.get('slurTo')
                or n.get('vocalDelivery') or n.get('origin') != 'transcribed' or n.get('midi') is None):
            return None
        return n['id']

    # Only revisit the short spans in the inflection audit, not a possibly
    # damaged or very long contour beyond the score.
    marked, report = set(), []
    for group in observed:
        if len(group) != 2 or not all(group):
            continue
        keys = [k for attack in group for k in attack]
        ids = [match(k) for k in keys]
        if None in ids or len(set(ids)) != len(ids) or marked.intersection(ids):
            continue
        pair = [(times[g[0]]['sourceStartSeconds'], times[g[-1]]['sourceEndSeconds']) for g in group]
        if not 0 < pair[1][1]-pair[0][0] <= 2 or pair[0][1] > pair[1][0]:
            continue
        t = np.arange(pair[0][0], pair[1][1], .01)
        voices = tuple(pitch_at(track, t) for track in (contour, mixed, backing))
        guide = _witness(pair, t, *voices, guides)
        if guide:
            marked.update(ids)
            report.append({'noteIds': ids, 'branchIds': keys, 'guideId': guide})
    return [dict(n, vocalDelivery='spoken') if n['id'] in marked else n for n in notes], report


def reconcile(directory, notes, clock, isolated, contour, mixed, guides, protected):
    if not (isolated['details'].get('vocalDelivery') or {}).get('rapidPairs') or not mixed or not guides:
        return notes, []
    folder = directory/'backing'
    path = folder/'vocals-fcpe.npz'
    if read_json(folder/'score-evidence.json').get('contourSha256') != file_sha256(path):
        raise ValueError('Missing or stale singing partner contour')
    with np.load(path, allow_pickle=False) as stored:
        backing = {key: stored[key] for key in ('time', 'f0', 'activation')}
    return resolve(notes, clock, isolated, contour, mixed, backing, guides, protected)
