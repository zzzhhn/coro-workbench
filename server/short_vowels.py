"""Check for a short, detached syllable before a decoded sung attack.

A pitch tracker can bridge two syllables or skip a short one entirely.
Measure the first vowel before the second consonant, in the combined vocal and
isolated lead stems. An empty cell or a steep volume change cannot supply it.
"""
from __future__ import annotations

import logging

import numpy as np
import soundfile as sf

from .lead_recovery import _rows
from .vocal_grid import VOICE_OFFSET


def _burst(reader, start, following):
    rate = reader.samplerate
    left = round((start - .08) * rate)
    if left < 0 or rate < 12000 or rate > 96000 or not .11 <= following - start <= .3:
        return None
    count = round((following + .05) * rate) - left
    if left + count > reader.frames:
        return None
    reader.seek(left)
    signal = reader.read(count, dtype='float64', always_2d=True).mean(axis=1)
    if len(signal) != count or not np.isfinite(signal).all():
        return None
    hop = round(.005 * rate)
    windows = np.lib.stride_tricks.sliding_window_view(signal, 4 * hop)[::hop]
    level = 10 * np.log10(np.mean(windows**2, axis=1) + 1.e-12)
    i = round((start * rate - left) / hop) - 2
    stop = round((following * rate - left) / hop) - 2
    peak = i - 1 + int(np.argmax(level[i-1:i+13]))
    if stop < peak + 4:
        return None
    dip = peak + 4 + int(np.argmin(level[peak+4:stop+1]))
    if (level[peak] < -36 or level[peak] - level[2:peak-2].min() < 9
            or min(level[peak], level[dip:].max()) - level[dip] < 12
            or level[peak-2:peak+3].min() < level[peak] - 6):
        return None
    # Three 40 ms views around the early vowel. A breath, plosive,
    # unpitched syllable or pure tone does not supply a pitch.
    size = hop * 8
    positions = (peak + 2 + np.array([-2, 0, 2])) * hop
    grid = np.arange(40, 81, .05)
    harmonics = np.arange(1, 6)
    hz = (440 * 2**((grid - 69) / 12))[:, None] * harmonics
    fft = 1 << (size * 4 - 1).bit_length()
    frames = signal[positions[:, None] + np.arange(-size//2, size//2)]
    spec = abs(np.fft.rfft(frames * np.hanning(size), fft))
    amp = spec[:, np.rint(hz * fft / rate).astype(int)]
    selected = np.argmax(np.sum(amp / np.sqrt(harmonics), axis=2), axis=1)
    pitch = grid[selected]
    peaks = amp[np.arange(3), selected] / np.maximum(spec.max(axis=1)[:, None], 1.e-8)
    if np.ptp(pitch) > .65 or peaks[:, 0].min() < .6 or np.min(peaks[:, 1:].max(axis=1)) < .1:
        return None
    return (float(pitch.mean()), (left + positions[1]) / rate, (left + (dip + 2) * hop) / rate)


def _detached(directory, field, prev, row, following, check):
    n = row['note']
    i = int(n['start'] * 4) - 1
    if (not 0 <= i < len(field.t) - 1 or field.activity[:2, i:i+2].min() < 7
            or field.curve[:2, i, 1].min() < 4 or field.curve[:2, i, 5].min() < -12
            or np.ptp(field.peak[:2, i]) > .025 or field.raw[:2, i].any()):
        return
    attack = float(field.peak[0, i])
    if attack < prev['end'] + .04 or abs(attack - field.t[i]) > .4 * field.step:
        return
    check()
    views = []
    for role, start in zip(('vocals', 'lead'), field.peak[:2, i]):
        with sf.SoundFile(directory / f'stem-{role}.wav') as f:
            views.append(_burst(f, float(start), row['start']))
    if not all(views):
        return
    (p, apex, end), (q, second, release) = views
    if (abs(apex - second) > .02 or abs(p - q) > .35 or abs(end - release) > .03
            or end - attack < .05 or row['start'] - end < .015
            or abs(p - n['midi']) > 5 or abs(q - n['midi']) > 5):
        return
    # The rise must already be voiced before the neighbouring vowel.
    # A shared drum hit or ringing consonant can survive both separators.
    early = field.voiced[:2, i, :field.voiced.shape[-1] // 3]
    if not (abs(early - np.array([p, q])[:, None]) < .85).any(axis=1).all():
        return
    # Resolve a half-step boundary towards a following repeated note
    # only when both observations are within a semitone of that note.
    pitch = round((p + q) / 2)
    if (following and n['midi'] == following['midi']
            and n['duration'] <= .5 and row['stop'] == following['start']
            and max(abs(p - n['midi']), abs(q - n['midi'])) < .7):
        pitch = n['midi']
    return pitch, attack, end, [(p, apex), (q, second)], i


def _ridge(reader, centre, pitch, *, original=False):
    """Is the same short harmonic ridge present away from a decaying tail?"""
    rate = reader.samplerate
    if not 12000 <= rate <= 96000:
        return
    hop = round(.01*rate)
    start = round(centre*rate) - 11*hop
    if start < 0 or start + 22*hop > reader.frames:
        return
    reader.seek(start)
    x = reader.read(22*hop, dtype='float32', always_2d=True).mean(axis=1)
    if len(x) != 22*hop or not np.isfinite(x).all():
        return
    size = 6*hop
    tiles = np.lib.stride_tricks.sliding_window_view(x, size)[::hop]
    fft = 1 << (4*size-1).bit_length()
    spec = abs(np.fft.rfft(tiles*np.hanning(size), fft))/size
    hz = 440*2**((pitch-69)/12)
    freq = np.fft.rfftfreq(fft, 1/rate)
    band = np.flatnonzero(abs(freq-hz) < max(.04*hz, 9))
    level = spec[:, band].max(axis=1)
    if original:
        return bool(np.count_nonzero(level[6:11] > .1*spec[6:11].max(axis=1)+.0005) >= 3)
    peak = 5 + int(np.argmax(level[5:12]))
    core = slice(peak-1, peak+2)
    bins = band[np.argmax(spec[core, :][:, band], axis=1)]
    measured = 69+12*np.log2(freq[bins]/440)
    # Require a new, pitched vowel in both vocal estimates. A sharp
    # consonant, a harmonic of the old note or reverb cannot supply it.
    second = spec[core, :][:, abs(freq-2*hz) < .07*hz].max(axis=1)
    if (level[peak] < .003 or level[peak] < 3*max(level[:3].min(), level[-3:].min())
            or (abs(measured-pitch) > .6).any() or np.ptp(measured) > .6
            or (level[core] < .5*spec[core].max(axis=1)).any()
            or (second < .08*level[core]).any()):
        return
    return float(np.median(measured)), centre+(peak-8)*.01


def _masked(directory, field, prev, row, check):
    """A weak syllable can sit under the previous decoder gate, in a
    written rest. Reassign only its source time, never shorten a written note.
    """
    n = prev['note']
    i = int(round(prev['stop']*4))
    if (prev['stop']*4 != i or n['duration'] < .5 or not .10 <= field.step <= .25
            or row['note']['start'] - prev['stop'] < .5 or not 1 <= i < len(field.t)-1
            or not .7*field.step <= prev['end']-field.t[i] <= 3*field.step
            or field.raw[:2, i].any() or not np.all(abs(field.core[:2, i-1]-n['midi']) < .65)):
        return
    # Use only simultaneous FCPE observations. The old vowel must
    # still be visible near the bar edge before a distinct note appears.
    a, b = field.voiced[:2, i]
    valid = (a > 0) & (b > 0) & (abs(a-b) < .55) & (abs(a-n['midi']) >= 2)
    if not np.any(abs(a[:3]-n['midi']) < .65):
        return
    spans = np.flatnonzero(np.diff(np.r_[False, valid, False])).reshape(-1, 2)
    runs = [(begin, end) for begin, end in spans if end-begin >= 3]
    if len(runs) != 1:
        return
    begin, end = runs[0]
    group = np.r_[a[begin:end], b[begin:end]]
    pitch = float(np.median(group))
    if (np.ptp(group) > .85 or not 48 <= pitch <= 79
            or abs(pitch-n['midi']) > 7 or not 1 <= abs(pitch-row['note']['midi']) <= 6):
        return
    centre = float(field.t[i]+VOICE_OFFSET*field.step+(begin+end-1)*.005)
    if row['start']-centre < .09 or prev['end'] < centre-.015:
        return
    check()
    with (sf.SoundFile(directory/'stem-vocals.wav') as mixed, sf.SoundFile(directory/'stem-lead.wav') as lead,
          sf.SoundFile(directory/'analysis.wav') as recording):
        evidence = [_ridge(reader, centre, pitch) for reader in (mixed, lead)]
        if not all(evidence) or not _ridge(recording, centre, pitch, original=True):
            return
    (p, x), (q, y) = evidence
    if abs(x-y) > .021 or abs(p-q) > .45:
        return
    start, stop = min(x, y)-.035, max(x, y)+.04
    if (start < field.t[i]-.015 or start > field.t[i]+.55*field.step
            or stop > row['start']-.035 or stop > field.t[i+1]+.035):
        return
    return int(round(np.median([p, q, pitch]))), start, stop, evidence, i


def recover(directory, field, notes, clock, check, *, protected=frozenset()):
    rows = _rows((notes, clock))
    if not rows or any(r['clock'].get('wordId') is not None for r in rows):
        return notes, clock, []
    out, times, evidence = [], [], []
    ids = {n['id'] for n in notes}
    linked = {n.get(key) for n in notes for key in ('tieTo', 'slurTo')}
    for k, row in enumerate(rows):
        n = row['note']
        out.append(n)
        times.append(row['clock'])
        if (not k or n.get('velocity', 1) <= 0 or notes[k-1].get('velocity', 1) <= 0
                or n['start'] * 4 % 1 or n['start'] - rows[k - 1]['stop'] < .25
                or n['id'] in linked
                or any(note.get(key) for note in [notes[k-1], n] for key in (
                    'vocalDelivery', 'locked', 'graceBefore', 'ornament', 'sourceTuplet', 'tuplet', 'tieTo', 'slurTo'))
                or row['clock'].get('onsetEvidence', 'original') not in ('original', 'decoder')):
            continue
        try:
            following = notes[k+1] if k+1 < len(notes) else None
            hit = _detached(directory, field, rows[k-1], row, following, check)
            masked = hit is None
            if masked and notes[k-1]['id'] not in linked and notes[k-1]['id'] not in protected:
                hit = _masked(directory, field, rows[k-1], row, check)
        except (OSError, sf.SoundFileError):
            logging.exception('Missing short-vowel evidence, keeping the syllable sequence')
            return notes, clock, []
        if not hit:
            continue
        pitch, attack, end, ((p, apex), (q, second)), i = hit
        key = f'vowel-{round(apex * 1000)}'
        if key in ids:
            continue
        ids.add(key)
        new = dict(id=key, midi=pitch, start=i / 4, duration=.25, origin='transcribed',
                   velocity=(.6 if masked else .8) * n.get('velocity', .7))
        # Each ID describes an observed stem peak, not an invented GAME event.
        marker = [f'peak-{role}-{round(t * 1000)}' for role, t in (('vocals', apex), ('lead', second))]
        time = dict(noteId=key, wordId=None, sourceIds=marker, fallback=False, consonantGapCandidate=False,
                    sourceStartSeconds=attack, sourceEndSeconds=end, onsetEvidence='spectral',
                    releaseEvidence='spectral', scoreStartSeconds=float(field.t[i]),
                    scoreEndSeconds=float(field.t[i+1]), vocalPhaseCorrectionSeconds=field.shift)
        item = dict(noteId=key, nextId=n['id'], observedMidi=[p, q], sourceIds=marker, midi=pitch)
        if masked:
            # The preceding written note already ended. Only its overly
            # broad source gate changes, with the old clock kept for review.
            item['previousClock'] = times[-2]
            times[-2] = dict(times[-2], sourceEndSeconds=attack, releaseEvidence='spectral')
        out.insert(-1, new)
        times.insert(-1, time)
        evidence.append(item)
    if not evidence or not _rows((out, times)):
        return notes, clock, []
    return out, times, evidence
