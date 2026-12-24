"""Follow an exposed low chord voice when the separate bass part drops out.

This is a measured line on an accompaniment stem, not an inferred root or
an assertion about the instrument. Never replace a bass-stem observation.
"""
from __future__ import annotations

import numpy as np

from .backing_spectrum import BASE, FPS
from .bass_line import VERSION as PERIODIC

VERSION = 'accompaniment-low-voice-1'
PARTIALS = np.rint(12*np.log2(np.arange(1, 22))).astype(int)


def _tones(bank, ref, beat):
    low = bank[:, :53-BASE]
    level, bottom = bank.max(axis=1), low.max(axis=1)
    second = np.partition(low, -2, axis=1)[:, -2]
    # Track the edges with a lower floor than the body. Two competing
    # fundamentals or a silent interval break, rather than bridge, a note.
    pitch = low.argmax(axis=1) + BASE
    present = (bottom >= np.maximum(.045*level, max(.15, .025*ref))) & (bottom > 1.35*second)
    notes = np.where(present, pitch, 0)
    edges = np.r_[0, np.flatnonzero(np.diff(notes))+1, len(notes)]
    for a, b in zip(edges, edges[1:]):
        if not notes[a] or b-a < FPS*max(.35, .7*beat):
            continue
        m = int(notes[a])
        strong = ((bottom[a:b] >= np.maximum(.10*level[a:b], .05*ref))
                  & (bottom[a:b] > 2*second[a:b]))
        # A single bright singer/instrument produces a whole harmonic
        # series. Require two other notes in the same chord, over time.
        distance = np.arange(bank.shape[1])+BASE-m
        higher = (distance >= 5) & ~np.isin(distance, PARTIALS)
        above = bank[a:b, higher] >= np.maximum(.1*level[a:b], .05*ref)[:, None]
        colors = sum(above[:, distance[higher] % 12 == i].any(axis=1) for i in range(12))
        paired = strong & (colors >= 2)
        if strong.mean() < .55 or paired.mean() < .45:
            continue
        yield dict(midi=m, start=float(a/FPS), end=float(b/FPS),
                   velocity=round(min(.78, .49+.48*float(np.median(bottom[a:b]))/ref), 3),
                   pairedFrames=int(paired.sum()))


def _plucks(bank, ref, beat, offset, a, b):
    """Look for the bottom string of a repeatedly struck chord, including
    voicings above the sustained-bass band. A beat is only a search window:
    measure BOTH the rise and the end of each sound on the stem clock.
    """
    step = beat * FPS
    radius = max(2, round(.14 * step))
    first = int(np.ceil((a - offset) / beat - .12))
    last = int(np.ceil((b - offset) / beat))
    for i in range(first, last):
        at = round((offset + i * beat) * FPS)
        x, y = at - radius, at + round(.45 * step)
        if x < 1 or y > len(bank):
            continue
        front = bank[at:y]
        weight = front.mean(axis=0)
        # Require one clear bottom under the arpeggio. In particular, a
        # weak harmonic of a note below it cannot stand in for the bass.
        active = np.flatnonzero(weight >= max(.13 * ref, .45 * weight.max()))
        if not len(active) or active[0] + BASE > 55:
            continue
        k = int(active[0])
        if k and weight[:k].max() > .45 * weight[k]:
            continue
        levels = bank[:, k]
        rise = levels[x:at+radius+1] - levels[x-1:at+radius]
        start = x + int(rise.argmax())
        peak = levels[start:y].max()
        if (start/FPS < a or peak < .22 * ref or rise.max() < .16 * peak or
                np.min(levels[x-1:start]) > .53 * peak):
            continue
        stop = min(round((offset + (i+1)*beat) * FPS), int(b*FPS), len(bank))
        quiet = np.flatnonzero(levels[start:stop] < max(.08*ref, .2*peak))
        if len(quiet):
            stop = start + int(quiet[0])
        if stop-start < max(4, .34*step):
            continue
        body = bank[start:stop]
        distance = np.arange(bank.shape[1]) - k
        higher = (distance >= 3) & ~np.isin(distance, PARTIALS)
        strong = body[:, higher] >= np.maximum(.06*ref, .12*body.max(axis=1))[:, None]
        colors = sum(strong[:, distance[higher] % 12 == j].any(axis=1) for j in range(12))
        paired = int((colors >= 2).sum())
        if paired < max(2, (stop-start)*.14):
            continue
        yield dict(start=start/FPS, end=stop/FPS, midi=k+BASE, pairedFrames=paired,
                   velocity=round(min(.78, .49+.48*float(np.median(levels[start:stop]))/ref), 3))


def _picked_phrases(spectra, ref, beat, offset, starts, stops, classes, sustained, check):
    # A detached string can disappear from the bass stem for many bars.
    # Require a run of re-attacks with real pitch changes, not an isolated
    # low note, the top of a held chord or a guessed continuation of a vamp.
    size = min(map(len, spectra.values())) / FPS
    for a, b in zip([0., *stops], [*starts, size]):
        if b-a < 7*beat:
            continue
        check()
        phrases = []
        for role, bank in spectra.items():
            group = []
            for n in _plucks(bank, ref, beat, offset, a, b):
                if (not group or n['start']-group[-1]['start'] > 2.3*beat
                        or abs(n['midi']-group[-1]['midi']) > 12):
                    group = []
                    phrases.append(group)
                if group:
                    group[-1]['end'] = min(group[-1]['end'], n['start'])
                group.append(dict(n, program=33, isDrum=False, sourceId=role,
                                  evidenceOrigins=[VERSION], articulationEvidence='repeated-pluck'))
        for group in phrases:
            start, end = group[0]['start'], group[-1]['end']
            if (len(group) < 8 or (len(group)-1)*beat < .65*(group[-1]['start']-start)
                    or len({n['midi'] % 12 for n in group} & classes) < 2):
                continue
            if any(other[0]['sourceId'] != group[0]['sourceId'] and len(other) >= 3
                   and other[0]['start'] < end and other[-1]['end'] > start for other in phrases):
                continue
            for note in group:
                if not any(n['start'] < note['end'] and n['end'] > note['start'] for n in sustained):
                    yield note


def exposed_bass(spectra, bass, beat, check, *, offset=0.):
    """Return complete, unambiguous phrases adjacent to a known bass line."""
    if (len(bass) < 6 or not spectra or not .3 <= beat <= 1.2
            or any(e.get('sourceId') != 'bass' or e.get('evidenceOrigins') != [PERIODIC] for e in bass)):
        return []
    ref = max(float(np.percentile(s.max(axis=1), 95)) for s in spectra.values())
    if ref < 1.:
        return []
    occupied = sorted((e['start'], e['end']) for e in bass)
    starts, stops = np.asarray(occupied).T
    if np.any(starts[1:] < stops[:-1] - 1.e-6):
        return []
    classes = {n['midi'] % 12 for n in bass}
    phrases = []
    for role, bank in spectra.items():
        check()
        group = []
        for n in _tones(bank, ref, beat):
            i = int(np.searchsorted(stops, n['start']+1/FPS))
            a = stops[i-1] if i else -np.inf
            b = starts[i] if i < len(starts) else np.inf
            if n['start'] < a-1/FPS or n['end'] > b+1/FPS:
                group = []
                continue
            n['start'], n['end'] = float(max(a, n['start'])), float(min(b, n['end']))
            if (not group or group[-1]['end'] < a or n['start']-group[-1]['end'] > .35*beat
                    or abs(group[-1]['midi']-n['midi']) > 12):
                group = []
                phrases.append((a, b, group))
            group.append(dict(n, program=33, isDrum=False, sourceId=role, evidenceOrigins=[VERSION]))
    results = []
    for a, b, group in phrases:
        t, u = group[0]['start'], group[-1]['end']
        if (len(group) < 3 or u-t < 4*beat or min(t-a, b-u) > 2*beat
                or len({n['midi'] % 12 for n in group} & classes) < 2):
            continue
        # A competing lower voice in a different stem makes the assignment
        # ambiguous. Do not splice together low notes from different players.
        if any(other is not group and other[0]['start'] < u and other[-1]['end'] > t
               for _, _, other in phrases):
            continue
        results.extend(group)
    picked = list(_picked_phrases(spectra, ref, beat, offset, starts, stops, classes, results, check))
    return sorted(results + picked, key=lambda n: n['start'])


def write_low_voice(events, grid, duration, notes, audit):
    """Quantize the independent stem without changing the original bass lattice.

    On a 25 Hz clock a rising edge of a sustained low note can lag by two
    frames. Prefer the eighth note within that tolerance. The earlier part
    owns both boundaries if notation extends past a measured release.
    """
    beat, offset = 60/grid['bpm'], grid['offsetSeconds']

    def tick(t):
        at = (min(duration, t)-offset)/beat
        pulse = round(at*2)/2
        return pulse if abs(pulse-at) <= min(.15, 2/FPS/beat) else round(at*8)/8

    changes = audit['boundaryChanges']
    spans = [(n['start'], n['start']+n['duration']) for n in notes]
    last = 0.
    for i, e in enumerate(sorted(events, key=lambda n: n['start'])):
        center = ((e['start']+e['end'])/2-offset)/beat
        left = max((b for a, b in spans if a <= center), default=0.)
        right = min((a for a, _ in spans if a > center), default=np.inf)
        a, b = max(last, left, tick(e['start'])), min(right, tick(e['end']))
        if b-a < .25:
            audit.setdefault('withheldLowVoice', []).append(e['start'])
            continue
        last = b
        key = f"low-{e['sourceId']}-{i}"
        notes.append(dict(id=key, start=a, duration=round(b-a, 9), midi=e['midi'], velocity=e['velocity'],
                          origin='transcribed', voice='1'))
        changes.append(dict(noteId=key, sourceId=e['sourceId'], reason=VERSION, articulation=None,
                            sourceStartSeconds=e['start'], sourceEndSeconds=e['end'],
                            scoreStartSeconds=offset+a*beat, scoreEndSeconds=offset+b*beat))
    audit.update(inputEvents=audit['inputEvents']+len(events), outputNotes=len(notes),
                 lowVoiceNotes=len(notes)-len(spans),
                 maximumOnsetShiftSeconds=max(abs(c['scoreStartSeconds']-c['sourceStartSeconds']) for c in changes),
                 maximumOffsetShiftSeconds=max(abs(c['scoreEndSeconds']-c['sourceEndSeconds']) for c in changes))
    notes.sort(key=lambda n: n['start'])
    changes.sort(key=lambda c: c['scoreStartSeconds'])
