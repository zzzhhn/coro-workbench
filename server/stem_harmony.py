"""Estimate harmony from the accompaniment, with a separate bass observation.

Use equal-time windows before any notation decisions. Do not let a crowded
written piano chord, the lead, or drum events vote twenty times for a root.
"""
from __future__ import annotations

import logging
from pathlib import Path

import numpy as np

from .accompaniment_bass import VERSION as LOW_VOICE, exposed_bass
from .backing_spectrum import BASE, FPS, RATE, _spectrum
from . import choir_colours, keyboard_gestures
from .comping import detached_chords
from .stem_signal import samples
from .strummed_harmony import hear_changes, strum_attacks

VERSION = 'accompaniment-segments-1'
NAMES = ('C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B')
SHAPES = {'': (0, 4, 7), 'm': (0, 3, 7), 'dim': (0, 3, 6), 'sus4': (0, 5, 7),
          'maj7': (0, 4, 7, 11), '7': (0, 4, 7, 10), 'm7': (0, 3, 7, 10),
          'm7b5': (0, 3, 6, 10), '6': (0, 4, 7, 9), 'm6': (0, 3, 7, 9),
          'add9': (0, 4, 7, 14), 'm9': (0, 3, 7, 10, 14), 'maj9': (0, 4, 7, 11, 14)}
STATES = [(root, label, tuple((root+n) % 12 for n in shape))
          for root in range(12) for label, shape in SHAPES.items()]
KEY_COLOURS = {'m6/9': (0, 3, 7, 9, 14), '6/9': (0, 4, 7, 9, 14),
               '9': (0, 4, 7, 10, 14), '7sus4': (0, 5, 7, 10)}
PIANO_STATES = STATES + [(root, label, tuple((root+n) % 12 for n in shape))
                         for root in range(12) for label, shape in KEY_COLOURS.items()]


def _chroma(peaks):
    # Remove a portion of the upper partials of a lower line, not the lower
    # line itself. Collapse octaves per frame before accumulating durations.
    signal = peaks.copy()
    for harmonic, fraction in [(12, .55), (19, .4), (24, .26), (28, .2), (31, .18)]:
        signal[:, harmonic:] -= fraction * peaks[:, :-harmonic]
    result = np.zeros((len(signal), 12), dtype=np.float32)
    for i in range(signal.shape[1]):
        pc = (i+BASE) % 12
        result[:, pc] = np.maximum(result[:, pc], signal[:, i])
    return result


def _fit(chroma, low, keys=None):
    """Separate root, chord colour and inversion. Extra tones have to pay for themselves."""
    x = chroma / max(chroma.max(), 1e-6)
    y = low / max(1., low.sum())
    score = []
    for root, name, pcs in STATES if keys is None else PIANO_STATES:
        r, third, fifth, *extensions = pcs
        if name in KEY_COLOURS:
            # The pedal can superimpose two successive chords. Demand a
            # sustained, simultaneous third (or fourth) and both colours
            # on the piano itself, before balancing its octave dynamics.
            together = keys[:, [third, *extensions]].all(axis=1)
            if together.sum() < max(4, .4*len(keys)):
                score.append(-np.inf)
                continue
        # The bass may carry a missing root, never a missing inner third.
        value = .94*max(x[r], y[r]) + x[third] + .8*x[fifth]
        value += .6*y[r] + .22*sum(y[t] for t in pcs[1:]) - .32
        if name in ('sus4', '7sus4') or fifth != (root+7) % 12:
            value -= .13
        if extensions:
            value += sum(.91*(x[t]-.53) for t in extensions)
            value -= .7*max(0., .4 - x[third])
            if name in ('6', 'm6', 'add9'):
                value -= .09
        score.append(value)
    return np.asarray(score)


def _segments(frames, bass_notes, beats, bpm, offset, floor, balanced=None, keys=None):
    """Half-bar observations with a change cost. Silence breaks a run."""
    states = STATES if keys is None else PIANO_STATES
    cost = np.zeros(len(states))
    history, windows = [], []
    for start in range(0, int(beats), 2):
        stop = min(start+2, beats)
        low = np.zeros(12)
        for n in bass_notes:
            overlap = min(stop, n['start']+n['duration']) - max(start, n['start'])
            if overlap > 0 and n['midi'] is not None:
                low[n['midi'] % 12] += overlap
        a, b = [max(0, round((offset+i*60/bpm)*FPS)) for i in (start, stop)]
        window = frames[a:b]
        # A lead-only bar stays unharmonised, even if a bass tail leaks in.
        pitches = np.mean(window, axis=0) if len(window) else np.zeros(12)
        active = (np.count_nonzero(pitches > max(floor, .13*pitches.max())) >= 2 and
                  np.count_nonzero(window.max(axis=1) > floor) >= max(3, .18*len(window)))
        # Short colour notes and passing basses should not force a change.
        if active and balanced is not None:
            pitches = balanced[a:b].mean(axis=0)
        values = _fit(pitches, low, None if keys is None else keys[a:b]) if active else np.zeros(len(states))
        best = int(cost.argmax())
        change = .37 if start % 4 else .20
        shared = np.where(active & (cost >= cost[best]-change), np.arange(len(states)), best)
        history.append(shared)
        windows.append((start, stop, low, active))
        cost = values + np.maximum(cost, cost[best]-change) if active else np.zeros(len(states))
    state = int(cost.argmax())
    chords = []
    for (start, stop, low, active), previous in reversed(list(zip(windows, history))):
        if active:
            root, label, pcs = states[state]
            symbol = NAMES[root]+label
            bass = int(low.argmax())
            if bass in pcs and bass != root and low[bass] >= .65*(stop-start):
                symbol += '/'+NAMES[bass]
            if chords and chords[-1]['symbol'] == symbol and chords[-1]['start'] == stop:
                chords[-1]['start'] = start
                chords[-1]['duration'] += stop-start
            else:
                shape = SHAPES.get(label) or KEY_COLOURS[label]
                chords.append(dict(start=start, duration=stop-start, symbol=symbol,
                                   pitches=[48+root+i for i in shape]))
        state = int(previous[state])
    return chords[::-1]


def _recurrent_sevenths(chords, frames, bass, beat, offset, floor):
    """Recover a quiet major seventh without fitting one to every triad.

    The mean chroma favours a loud root over a quieter sustained colour.
    Require co-voicing in the same frames, a bass anchor and a second
    occurrence. A single passing note in the same key isn't a witness.
    """
    candidates = {}
    for chord in chords:
        root = chord['pitches'][0]
        shape = tuple(p - root for p in chord['pitches'])
        if shape not in (SHAPES[''], SHAPES['add9']):
            continue
        start, duration = chord['start'], chord['duration']
        stop = start + duration
        low = sum(max(0, min(stop, n['start'] + n['duration']) - max(start, n['start']))
                  for n in bass if n['midi'] is not None and (n['midi'] - root) % 12 == 0)
        if low < duration / 2:
            continue
        a, b = (int(np.ceil((offset + t * beat) * FPS - 1e-6)) for t in (start, stop))
        if a < 0 or b > len(frames) or b - a < 6:
            continue
        here = frames[a:b]
        level = here.max(axis=1)
        r, third, flat, seventh = here[:, [(root + j) % 12 for j in (0, 4, 10, 11)]].T
        together = ((level >= floor) & (r > .13 * level) & (third > .13 * level) &
                    (seventh > .16 * level) & (seventh > 1.5 * flat))
        edges = np.diff(np.r_[0, together, 0])
        runs = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
        if together.mean() >= .5 and runs.max(initial=0) >= 6:
            candidates.setdefault(root, []).append((chord, int(together.sum())))

    changes = []
    for root, group in candidates.items():
        if len({c['start'] // 4 for c, _ in group}) < 2:
            continue
        for chord, count in group:
            label = 'maj9' if len(chord['pitches']) == 4 else 'maj7'
            changes.append(dict(start=chord['start'], before=chord['symbol'], frames=count))
            chord.update(symbol=NAMES[root % 12] + label, pitches=[root + i for i in SHAPES[label]])
    return changes


def _pedal_dominants(chords, frames, bass, beat, offset, floor):
    """Distinguish a dominant over its seventh from a diminished upper triad.

    A repeated pedal can outweigh the quieter root in the accompaniment.
    Preserve the inversion. Neither a tritone nor a neighbouring chord is
    enough: require the whole chord to sound together on both returns.
    """
    def low_line(start, stop):
        weight = np.zeros(12)
        for n in bass:
            if n['midi'] is not None:
                weight[n['midi'] % 12] += max(0, min(stop, n['start']+n['duration']) - max(start, n['start']))
        pedal = int(weight.argmax())
        if weight[pedal] >= max(.25*(stop-start), .55*weight.sum()):
            return pedal

    def sustained(mask, share):
        edges = np.diff(np.r_[0, mask, 0])
        runs = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
        return mask.mean() >= share and runs.max(initial=0) >= 5

    returns = {}
    for prev, c in zip(chords, chords[1:]):
        start = c['start']
        if prev['start'] + prev['duration'] != start:
            continue
        stop = start + c['duration']
        pedal = low_line(start, stop)
        if pedal is None or pedal != low_line(max(prev['start'], start-2), start):
            continue
        root = (pedal+2) % 12
        tones = [(root+i) % 12 for i in KEY_COLOURS['9']]
        # A competing chord member or a real alternative bass wins.
        if not all(p % 12 in tones for p in c['pitches']):
            continue
        a, b = (round((offset+t*beat)*FPS) for t in (start, stop))
        if a < 0 or b > len(frames) or b-a < 6:
            continue
        here = frames[a:b]
        level = here.max(axis=1)
        live = here[:, tones] >= np.maximum(.5*floor, .1*level[:, None])
        together = live[:, :4].all(axis=1) & (level >= floor)
        if not sustained(together, .4):
            continue
        ninth = sustained(together & live[:, 4], .35)
        if not ninth and any(p % 12 == tones[4] for p in c['pitches']):
            continue
        returns.setdefault(root, []).append((c, ninth, int(together.sum())))

    changes = []
    for root, group in returns.items():
        if len({c['start']//4 for c, _, _ in group}) < 2:
            continue
        for c, ninth, count in group:
            suffix, shape = ('9', KEY_COLOURS['9']) if ninth else ('7', SHAPES['7'])
            symbol = NAMES[root] + suffix + '/' + NAMES[(root+10) % 12]
            if c['symbol'] == symbol:
                continue
            changes.append(dict(start=c['start'], before=c['symbol'], after=symbol, frames=count))
            c.update(symbol=symbol, pitches=[48+root+i for i in shape])
    return changes


def _piano_releases(chords, piano, rest, beats, beat, offset, floor):
    """A half-bar mean can hide the release of a quiet, pedalled chord.

    Track the same simultaneous keys across the boundary, stopping at the
    first loss of support. Never use the following chord to fill a gap.
    """
    changes = []
    for index, chord in enumerate(chords):
        stop = chord['start'] + chord['duration']
        limit = min(stop+2, chords[index+1]['start'] if index+1 < len(chords) else beats)
        if limit < stop+.5:
            continue
        a, b, c = (round((offset+t*beat)*FPS) for t in (stop-.25, stop, limit))
        if a < 0 or b >= len(piano) or b <= a:
            continue
        frame = piano[a:c]
        level = frame.max(axis=1)
        live = frame >= np.maximum(.35*floor, .1*level[:, None])
        common = live[:b-a].all(axis=0)
        if not common.any() or sum(common[i % 12] for i in chord['pitches']) < 2:
            continue
        held = ((live[:, common].sum(axis=1) >= 3) & (level > 1.5*rest[a:c].max(axis=1)))
        length = int(np.logical_and.accumulate(held).sum()) - (b-a)
        extra = min(limit-stop, np.floor((length+.5)*4/(beat*FPS))/4)
        if extra >= .5:
            chord['duration'] += float(extra)
            changes.append(dict(fromBeat=stop, endBeat=stop+float(extra), frames=length))
    return changes


def analyze_accompaniment(directory: Path, parts, beats, bpm, offset, check=lambda: None,
                          spectra=None, *, piano_line=False):
    if spectra is None:
        spectra = read_spectra(directory, check)
    audit = dict(version=VERSION, status='insufficient', stems=list(spectra),
                 windowBeats=2, claimsMusicalCorrectness=False)
    if not spectra or max(map(len, spectra.values()))-min(map(len, spectra.values())) > 1:
        return [], audit
    length = min(map(len, spectra.values()))
    chroma = {name: _chroma(peaks[:length]) for name, peaks in spectra.items()}
    frames = sum(chroma.values())
    ref = float(np.percentile(frames.max(axis=1), 95))
    if ref < .2:
        return [], audit
    bass = [n for p in parts if p['role'] == 'bass' for n in p['notes']]
    floor = max(.06, ref*.018)
    balanced = keys = None
    if piano_line and 'piano' in chroma:
        # A low octave can ring five times louder than the key defining
        # the harmony. Cap each key's vote on piano-led frames only. Use
        # the original signal for silence, note timing and all other stems.
        piano = chroma['piano']
        level = piano.max(axis=1)
        clear = (level > .07*ref) & (level > 1.5*(frames-piano).max(axis=1))
        if clear.any():
            balanced = frames.copy()
            balanced[clear] = np.minimum(5*piano[clear], level[clear, None])
            keys = clear[:, None] & (piano > np.maximum(.5*floor, .1*level[:, None]))
            audit['pianoBalance'] = dict(frames=int(clear.sum()), version='piano-balance-1')
    chords = _segments(frames, bass, beats, bpm, offset, floor, balanced, keys)
    colours = _recurrent_sevenths(chords, frames, bass, 60/bpm, offset, floor)
    if colours:
        audit['recurrentSevenths'] = colours
    pedals = _pedal_dominants(chords, frames, bass, 60/bpm, offset, floor)
    if pedals:
        audit['pedalDominants'] = pedals
    if keys is not None:
        releases = _piano_releases(chords, piano, frames-piano, beats, 60/bpm, offset, floor)
        if releases:
            audit['pianoReleases'] = releases
    audit.update(status='measured' if chords else 'insufficient', segments=len(chords),
                 coverage=round(sum(c['duration'] for c in chords)/max(1, beats), 4))
    return chords, audit


def read_spectra(directory, check):
    return {key: _spectrum(samples(path, RATE, check), check) for key in ('piano', 'guitar', 'other')
            if (path := directory/f'stem-{key}.wav').is_file()}


def _dynamics(events, spectra):
    """Use the same level reference for the three stems, retaining the original attacks."""
    ceiling = max(np.percentile(s.max(axis=1), 95) for s in spectra.values())
    if ceiling < .2:
        return events
    result = []
    for e in events:
        p, column = e['program'], e['midi'] - BASE
        if e['isDrum'] or 32 <= p <= 39 or p in (100, 101):
            result.append(e)
            continue
        key = e.get('sourceId') or ('guitar' if 24 <= p <= 31 else 'piano' if p < 8 else 'other')
        s = spectra.get(key)
        a, b = round(e['start']*FPS), round(min(e['start']+.28, e['end']+.04)*FPS)
        if s is None or column < 0 or column >= s.shape[1] or not 0 <= a < b <= len(s):
            result.append(e)
            continue
        # A separated instrument can lose a note to another stem. Use some of
        # the shared energy as corroboration and never gate a note on loudness.
        level = max(float(part[a:b, column].max())*(1 if name == key else .30)
                    for name, part in spectra.items())
        level = min(1., level / ceiling)
        strength = .35 + .73 * level**.37
        result.append(dict(e, velocity=round(min(1., e.get('velocity', .75)*strength), 3)))
    return result


def resolve_accompaniment(directory, events, grid, duration, check=lambda: None):
    """One pass for colour and attack strength, always on the input clock."""
    try:
        spectra = read_spectra(directory, check)
        bpm, offset = grid['bpm'], grid['offsetSeconds']
        beats = 4 * int(np.ceil((duration-offset)*bpm/240))
        if not spectra or any(not len(s) or abs(len(s)/FPS-duration) > .1 or not np.isfinite(s).all()
                              for s in spectra.values()):
            return events, [], dict(version=VERSION, status='missing_or_unaligned')
        line = [e for e in events if not e['isDrum'] and 32 <= e['program'] <= 39]
        extra = exposed_bass(spectra, line, 60/bpm, check, offset=offset)
        bass = [dict(midi=e['midi'], start=(e['start']-offset)*bpm/60,
                     duration=(e['end']-e['start'])*bpm/60) for e in line+extra]
        chords, report = analyze_accompaniment(directory, [dict(role='bass', notes=bass)],
                                               beats, bpm, offset, spectra=spectra,
                                               piano_line=any(e.get('articulationEvidence') == 'piano-attack'
                                                              for e in extra))
        # Short leaks into a largely silent accompaniment do not warrant a
        # wholesale replacement of the symbolic proposal.
        if not chords or report.get('coverage', 0) < .4:
            return events, [], {**report, 'used': False}
        if extra:
            report['lowVoice'] = dict(version=LOW_VOICE, measured=len(extra),
                                      stems=sorted({e['sourceId'] for e in extra}), claimsInstrumentTruth=False)
            if any(n.get('articulationEvidence') == 'piano-attack' for n in extra):
                keys = keyboard_gestures.measure(spectra, grid, beats, check)
                if keys:
                    report['keyboardGestures'] = keys
            picked = {n['sourceId'] for n in extra if n.get('articulationEvidence') == 'repeated-pluck'}
            if picked:
                check()
                colours = {k: _chroma(spectra[k]) for k in picked}
                chords, changes = hear_changes(chords, extra, colours,
                                                60/bpm, offset)
                if changes:
                    report.update(strummedColours=changes, segments=len(chords))
                if len(picked) == 1:
                    stem, = picked
                    strokes = strum_attacks(spectra[stem], colours[stem], 60/bpm, offset, beats, check)
                    if strokes:
                        report.update(strumAttacks=strokes, strumStem=stem)
        report['detached'] = detached_chords(spectra, line, 60/bpm, check)
        report['colours'] = choir_colours.measure(spectra, grid, beats, check)
        return _dynamics(events, spectra)+extra, chords, {**report, 'used': True}
    except (OSError, RuntimeError, ValueError):
        logging.exception('Accompaniment spectra unavailable')
        return events, [], dict(version=VERSION, status='unavailable')
