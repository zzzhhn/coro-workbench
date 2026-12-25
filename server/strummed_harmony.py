"""Hear a changing chord colour under the same re-attacked low string."""
from __future__ import annotations

from collections import defaultdict
import math

import numpy as np

from .backing_spectrum import BASE, FPS


def strum_attacks(peaks, chroma, beat, offset, beats, check):
    """Track repeated upper-string strokes independently of the low notes.

    Peaks are already on the recording clock. A neighbour can confirm a
    subdivision, but cannot supply a missing stroke in a stop or break.
    """
    if (not .4 <= beat <= 1.2 or not math.isfinite(offset) or beats < 12 or len(peaks) < FPS
            or peaks.ndim != 2 or chroma.shape != (len(peaks), 12)
            or not np.isfinite(peaks).all() or not np.isfinite(chroma).all()):
        return {}
    upper = np.sqrt(np.maximum(peaks[:, 55-BASE:], 0))
    flux = np.linalg.norm(np.maximum(0., upper[2:]-upper[:-2]), axis=1)
    floor = max(.5, float(np.percentile(flux, 95)) * .34)
    spans = np.ceil((offset + (np.arange(4*beats+1)-.46) * beat/4) * FPS).astype(int)
    votes = np.zeros((beats//4, 16))
    for bar, row in enumerate(votes):
        if not bar % 16:
            check()
        edges = spans[16*bar:16*bar+17]
        if edges[0] < 2 or edges[-1] > len(peaks):
            continue
        for i, (a, b) in enumerate(zip(edges, edges[1:])):
            row[i] = flux[a-2:b-2].max(initial=0)
    if len(votes) < 3:
        return {}
    # Local maxima across the entire line, including the barline.
    left, right = np.roll(votes, 1), np.roll(votes, -1)
    left[0, 0] = right[-1, -1] = 0
    attacks = (votes >= floor) & (votes >= left) & (votes > right)
    result = {}
    for bar, row in enumerate(attacks):
        near = attacks[max(0, bar-4):bar+5]
        repeated = np.flatnonzero(row & (near.sum(axis=0) >= max(3, len(near)*.45)))
        if len(repeated) < 3 or sum(repeated % 4 != 0) < 2:
            continue
        a, b = (round((offset+at*beat)*FPS) for at in (bar*4, bar*4+4))
        energy = chroma[a:b].mean(axis=0)
        if energy.max() < .5:
            continue
        result[bar*4] = dict(version='strum-attacks-1', offsets=(repeated/4).tolist(),
                             chroma=np.rint(energy/energy.max()*100).astype(int).tolist())
    return result


def _extension(chord, frames):
    root, *rest = chord['pitches']
    shape = tuple(m-root for m in rest)
    if not len(frames) or shape not in ((3, 7), (4, 7), (3, 6), (4, 7, 10)):
        return
    level = frames.max(axis=1)
    mask = frames[:, (root + np.arange(12)) % 12] > np.maximum(.65, level*.10)[:, None]
    third = shape[0]
    together = mask[:, 0] & mask[:, third]
    if together.mean() < .35 or mask[:, 7-third].sum() >= .8 * together.sum():
        return

    def support(step):
        shared = together & mask[:, step]
        edges = np.diff(np.r_[0, shared, 0])
        runs = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
        if runs.max(initial=0) < max(3, round(.045*len(frames))) or shared.mean() < .26:
            return 0
        return int(shared.sum())

    six, seven, nine = (support(i) for i in (9, 10, 2))
    if shape[1] == 6:
        if not six or seven or not support(6):
            return
        suffix, degrees = 'dim7', [3, 6, 9]
    elif third == 3:
        if bool(six) == bool(seven):
            return
        suffix = ('m6/9' if nine else 'm6') if six else ('m9' if nine else 'm7')
        degrees = [3, 7, 9 if six else 10] + ([14] if nine else [])
    else:
        if not seven or support(11):
            return
        suffix = '13' if six else '9' if nine else '7'
        degrees = [4, 7, 10] + ([14] if nine else []) + ([21] if six else [])
    label = chord['symbol'][0:2] if chord['symbol'][1:2] in ('b', '#') else chord['symbol'][0]
    return label+suffix, [root] + [root+i for i in degrees], dict(sixth=six, seventh=seven, ninth=nine)


def hear_changes(chords, plucks, spectra, beat, offset):
    """Only split complete bars with local evidence and an independent return.

    The timbre must be the same as the one carrying the plucked note. Do
    not pool staggered tones, different instruments or neighbouring bars.
    """
    by_bar = defaultdict(list)
    for n in plucks:
        if n.get('articulationEvidence') != 'repeated-pluck':
            continue
        onset = (n['start']-offset)/beat
        if abs(onset-round(onset)) <= .18:
            by_bar[round(onset)//4*4].append(n)
    options = defaultdict(list)
    for start, notes in sorted(by_bar.items()):
        stem = notes[0]['sourceId']
        chord = next((c for c in chords if c['start'] <= start and
                      c['start'] + c['duration'] >= start+4 and '/' not in c['symbol']), None)
        if (not chord or len(notes) < 2 or stem not in spectra or
                any(n['sourceId'] != stem or (n['midi']-chord['pitches'][0]) % 12 for n in notes)):
            continue
        i, j = (round((offset+t*beat)*FPS) for t in (start, start+4))
        if i < 0 or j > len(spectra[stem]):
            continue
        item = _extension(chord, spectra[stem][i:j])
        if item and item[0] != chord['symbol']:
            label, pitches, support = item
            options[stem, label].append(dict(start=start, stem=stem, before=chord['symbol'],
                                             symbol=label, pitches=pitches, frames=support))
    changes = {row['start']: row for group in options.values() if len(group) >= 2 for row in group}
    if not changes:
        return chords, []
    result = []
    for chord in chords:
        a, b = chord['start'], chord['start'] + chord['duration']
        for t in range(math.ceil(a/4)*4, int(b)-3, 4):
            if t not in changes:
                continue
            if t > a:
                result.append(dict(chord, start=a, duration=t-a))
            result.append(dict(start=t, duration=4, symbol=changes[t]['symbol'], pitches=changes[t]['pitches']))
            a = t+4
        if a < b:
            result.append(dict(chord, start=a, duration=b-a))
    return result, [changes[i] for i in sorted(changes)]
