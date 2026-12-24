"""Short chord attacks on the recording clock, separate from held harmony.

A two-beat harmonic estimate can miss the rests in a sparse accompaniment.
Listen on both sides of each bass attack for a detached chord. These are
cues for writing other parts, never claims that a singer sang these notes.
"""
from __future__ import annotations

from copy import deepcopy

import numpy as np

from .backing_spectrum import BASE, FPS
from .bass_line import VERSION as PERIODIC

VERSION = 'detached-chords-1'


def _chord(peaks, peak, low):
    """Keep simultaneous pitch classes. A single rich tone is not a chord."""
    weight = peaks.mean(axis=0)
    sounding = peaks >= .105*peak
    supported = sounding.sum(axis=0) >= max(2, len(peaks)*.4)
    bins = [int(j)+48 for j in np.flatnonzero(supported & (weight >= .14*weight.max()))]
    # Reject bass spill and strong overtones of a single instrument, even
    # when the octave is louder than the fundamental. A weak neighbour
    # within a semitone might just be the same pitch changing bins.
    partials = (0, 12, 19, 24, 28, 31, 34, 36, 38, 40)
    if len(bins) < 2 or all(p-bins[0] in partials for p in bins):
        return []
    # A complete major triad in the treble can coincide with partials 5,
    # 6 and 8. Only infer spill when lower partials are actually present.
    if bins[0]-low <= 19 and all(p-low in partials for p in bins):
        return []
    # Fold octaves only after checking for a quieter fundamental.
    pitches = []
    for pitch in sorted(bins, key=lambda m: -weight[m-48]):
        if all((pitch-m) % 12 for m in pitches):
            pitches.append(pitch)
            if len(pitches) == 5:
                break
    if any(2 <= (m-p) % 12 <= 10 and abs(m-p) not in partials
           and (sounding[:, m-48] & sounding[:, p-48]).sum() >= 2
           for m in pitches for p in pitches):
        return pitches
    return []


def detached_chords(spectra, bass, beat, check):
    if not spectra or not .35 <= beat <= .9:
        return []
    size = min(len(s) for s in spectra.values())
    if not size:
        return []
    mid = sum(s[:size, 48-BASE:] for s in spectra.values())
    level = mid.max(axis=1)
    if not np.isfinite(level).all():
        return []
    floor = max(.65, .01*float(np.percentile(level, 95)))
    cues = []
    for i, n in enumerate(bass):
        if i % 64 == 0:
            check()
        if (n.get('sourceId') != 'bass' or n.get('evidenceOrigins') != [PERIODIC]
                or not .14 <= (n['end']-n['start'])/beat <= .72):
            continue
        a, b, c, d, e = [round(FPS*(n['start'] + dt*beat)) for dt in (-.32, -.1, .36, .55, .79)]
        if a < 0 or e > size:
            continue
        peak = float(level[b:c].max())
        # An attack needs a 10 dB rise. Allow a previous chord to ring
        # into it but require a deeper drop after it to justify a rest.
        if peak < floor or level[a:b].mean() > .316*peak or level[d:e].mean() > .18*peak:
            continue
        # The release matters as much as the attack. Do not call a sustained
        # string chord a succession of stabs because the bassist rearticulates.
        body = np.flatnonzero(level[b:d] >= .32*peak)+b
        if len(body) < 3 or np.diff(body).max() > 1 or abs(body[0]/FPS-n['start']) > .085:
            continue
        pitches = _chord(mid[body], peak, n['midi'])
        if not pitches:
            continue
        cues.append(dict(bassSeconds=n['start'], sourceStartMs=int(body[0])*1000//FPS,
                         sourceEndMs=(int(body[-1])+1)*1000//FPS, pitches=pitches, peak=round(peak, 3)))
    return cues


def comping_cues(harmony, parts, timing, grid, chords):
    """Bind every cue to its scored bass and its local chord context."""
    attacks = {v['bassSeconds']: v for v in harmony.get('detached', [])}
    part = next((p for p in parts if p['id'] == 'bass'), None)
    if not attacks or not part:
        return None
    by_id = {c['noteId']: attacks[c['sourceStartSeconds']] for c in timing.get('bass', {}).get('boundaryChanges', [])
             if c['sourceStartSeconds'] in attacks}
    groups = []
    for bar in sorted({int(n['start']//4) for n in part['notes'] if n['id'] in by_id}):
        a, b = bar*4, bar*4+4
        notes = [n for n in part['notes'] if n['start'] < b and n['start']+n['duration'] > a]
        if (not 2 <= len(notes) <= 5 or not all(n['id'] in by_id and a <= n['start']
                and n['start']+n['duration'] <= b and n['duration'] <= .75 for n in notes)):
            continue
        if not any(n['start'] % 1 for n in notes) or any(
                abs(by_id[n['id']]['sourceStartMs']/1000 - grid['offsetSeconds'] - n['start']*60/grid['bpm']) > .08
                for n in notes):
            continue
        accents = []
        for n in notes:
            attack = by_id[n['id']]
            accents.append(dict(id=n['id'], midi=n['midi'], start=n['start'], duration=n['duration'], velocity=n['velocity'],
                                sourceStartMs=attack['sourceStartMs'], sourceEndMs=attack['sourceEndMs'],
                                pitches=attack['pitches']))
        groups.append(dict(start=a, accents=accents,
                           chords=[deepcopy(c) for c in chords if c['start'] < b and c['start']+c['duration'] > a]))
    if len(groups) >= 2:
        return dict(version=VERSION, partId=part['id'], bpm=grid['bpm'], offsetSeconds=grid['offsetSeconds'], bars=groups)
