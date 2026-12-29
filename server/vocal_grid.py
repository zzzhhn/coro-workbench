"""Short vowel, consonant and crossing evidence for a fresh recording draft.

The three inputs stay on the recording clock. A slot is a neighbourhood in
which to look for an articulation, never evidence of an articulation itself.
"""
from __future__ import annotations

import hashlib
import math

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d, uniform_filter1d

from .backing_spectrum import _check_clock, backing_contour
from .stem_signal import samples
from .storage import read_json

MIX, LEAD, BACKING = range(3)
RATE = 16000
HOP = 80
VOICE_OFFSET = .18
FPS = RATE // HOP
BAND_EDGES = np.geomspace(320, 7200, 40) - 225


def contour_digest(track):
    """Identify the measured pitch clock independently of its cache location."""
    digest = hashlib.sha256()
    for values in _check_clock(track):
        digest.update(np.asarray(values, dtype='<f8').tobytes())
    return digest.hexdigest()


def _spectrum(signal, check):
    """Local contrasts in overlapping bands. Avoid materializing a whole-song STFT."""
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(signal, 320), 640)[::HOP]
    window = np.hanning(640).astype('f')
    hz = np.arange(513)[:, None] * (RATE / 1024)
    edges = BAND_EDGES
    up, down = (hz - edges[:-2]) / np.diff(edges)[:-1], (edges[2:] - hz) / np.diff(edges)[1:]
    weights = np.maximum(0, np.minimum(up, down)).astype('f')
    power = np.empty((len(frames), weights.shape[1]), 'f')
    for start in range(0, len(frames), 256):
        check()
        block = abs(rfft(frames[start:start+256] * window, 1024, workers=1)) ** 2
        power[start:start+len(block)] = block @ weights
    return power


def _contrasts(power):
    total = power.sum(axis=1)
    floor = max(1e-8, float(np.percentile(total, 80)) * .0004)
    level = 10 * np.log10(total + floor)
    low = 10 * np.log10(power[:, :27].sum(axis=1) + floor * .5)
    high = 10 * np.log10(power[:, 27:].sum(axis=1) + floor * .05)
    # Remove loudness before comparing timbre. A swell of one held vowel
    # should not look like a sequence of new syllables.
    shape = np.log(power + total[:, None] * 2e-4 + floor * .07)
    shape -= shape.mean(axis=1, keepdims=True)
    change = np.zeros_like(level)
    change[6:-6] = np.linalg.norm(shape[12:] - shape[:-12], axis=1) * .16
    rise = np.zeros_like(level)
    rise[6:-7] = low[13:] - low[:-13]
    dip = np.minimum(maximum_filter1d(low, 15, origin=7), maximum_filter1d(low, 15, origin=-7)) - low
    attack = .65 * rise + .7 * dip + 2.5 * change
    return np.stack((attack, dip, rise, change, high - low), axis=1), level - np.percentile(level, 85), shape


def _features(signal, times, step, check):
    onset, level, shape = _contrasts(_spectrum(signal, check))
    width = round(min(.098, step * .72) * FPS)

    def at(values, lag, op):
        positions = np.clip(np.rint((times + lag) * FPS).astype(int), 0, len(values)-1)
        return op(values, width, axis=0)[positions]

    # The consonant and the following vowel often belong to the same note.
    edge = at(onset, .02, maximum_filter1d)
    body = at(level, step * .58, maximum_filter1d)
    timbre = at(shape, step * .58, uniform_filter1d)
    pos = np.rint((times + .02) * FPS).astype(int)[:, None]
    search = np.clip(pos + np.arange(width) - width//2, 0, len(onset)-1)
    peak = search[np.arange(len(times)), onset[search, 0].argmax(axis=1)] / FPS
    # The windows around neighbouring beats do not cover every decoder
    # attack at slow tempi. Retain a single transient channel (5 ms) so a
    # short consonant between two windows can still veto a note merge.
    return np.column_stack((edge, body)), timbre, peak, onset[:, 0].copy()


def _voiced(times, step, track):
    tm, f0, act = _check_clock(track)
    if len(tm) < 2 or np.max(abs(np.diff(tm)-.01)) > .001:
        raise ValueError('Discontinuous singing clock')
    hop = .01
    if (not np.isfinite(f0).all() or not np.isfinite(act).all()
            or abs(tm[0]) > .02 or abs(tm[-1] - times[-1]) > step + .025):
        raise ValueError('Mismatched singing clock')
    pitches = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    ts = times[:, None] + np.arange(VOICE_OFFSET * step, step * 1.08, hop)
    ix = np.searchsorted(tm, ts).clip(0, len(tm)-1)
    valid = (act[ix] >= .48) & (f0[ix] > 50) & (abs(ts - tm[ix]) <= hop * 1.1)
    return np.where(valid, pitches[ix], 0.)


def _attacks(times, step, shift, events):
    pitch = np.zeros(len(times))
    ids = np.full(len(times), -1, int)
    lag = np.full(len(times), np.inf)
    for i, event in enumerate(events):
        k = round((event['start'] - shift - times[0]) / step)
        if k < 0 or k >= len(times) or event['end'] - event['start'] <= .03:
            continue
        delay = event['start'] - times[k]
        if abs(delay - shift) < abs(lag[k] - shift):
            lag[k], pitch[k], ids[k] = delay, event['midiFloat'], i
    return pitch, ids, lag


class VocalGrid:
    """Bounded, transient evidence. Neither the score nor a saved job gets frame arrays."""

    def __init__(self, grid, shift, events, tracks, features):
        self.step = 60 / grid['bpm'] / 4
        self.t = np.arange(grid['offsetSeconds'], tracks[0]['time'][-1]+self.step, self.step)
        self.shift = shift
        self.events = events
        views = [_attacks(self.t, self.step, shift, stream) for stream in events]
        self.raw, self.rawix, self.lag = map(np.array, zip(*views))
        self.voiced = np.array([_voiced(self.t, self.step, track) for track in tracks])
        ordered = np.sort(np.where(self.voiced > 0, self.voiced, np.inf))
        n = np.sum(self.voiced > 0, axis=2)
        self.core = np.take_along_axis(ordered, (n // 2)[:, :, None], axis=2)[:, :, 0]
        self.core[n < 2] = 0
        curves, vowels, peaks, self.transients = zip(*(features(self.t, self.step, i) for i in range(3)))
        self.curve, self.vowel, self.peak = map(np.array, (curves, vowels, peaks))
        self.activity = self.curve[:, :, 0]
        self.novel = np.linalg.norm(np.diff(self.vowel, axis=1, prepend=self.vowel[:, :1]), axis=2)

    def support(self, pitch):
        return np.mean(abs(self.voiced - np.atleast_1d(pitch)[:, None]) < .64, axis=2)

    def witnesses(self, slot, pitch, sustain):
        """Actual events, never a rounded grid position presented as a raw attack."""
        for side, name in enumerate(('game', 'lead', 'backing')):
            for i in ([slot, slot-1] if sustain and slot else [slot]):
                index = self.rawix[side, i]
                if index < 0:
                    continue
                event = self.events[side][index]
                distance = abs(event['midiFloat'] - pitch)
                if distance > .85 and not (sustain and abs(distance-12) < .75):
                    continue
                if i != slot and (event['end'] < self.t[slot]+self.step or
                                  event['start'] < self.t[slot]-self.step):
                    continue
                yield f'{name}-{index}', event
                break


def measure(directory, grid, shift, mixed, lead, check, *, hashes):
    """Only after branch recognition has verified source, weights and stem identity."""
    check()
    rows = [read_json(directory / folder / 'raw.json') for folder in ('game', 'branch-scores', 'backing')]
    roles = ('vocals', 'lead', 'backing')
    if any(row['sourceSha256'] != hashes[role] for row, role in zip(rows, roles)):
        raise ValueError('Vocal decoder and stem disagree')
    tracks = (mixed, lead, backing_contour(directory))
    duration = rows[0]['seconds']
    if (not 0 < duration <= 600 or any(abs(t['time'][-1] - duration) > .03 for t in tracks)
            or any(r['referenceUsed'] is not False or r['startSeconds'] != 0 or not r['events']
                   or not abs(r['seconds']-duration) <= .001 or r['modelHashes'] != rows[0]['modelHashes'] for r in rows)):
        raise ValueError('Unaligned voice analysis')
    for row in rows:
        previous = 0
        for event in row['events']:
            if (not previous <= event['start'] < event['end'] <= duration+.05
                    or not math.isfinite(event['midiFloat']) or not 0 < event['midiFloat'] < 128):
                raise ValueError('Invalid vocal decoder event')
            previous = event['start']

    def profiles(times, step, i):
        role = roles[i]
        wave = samples(directory / f'stem-{role}.wav', RATE, check)
        if abs(len(wave)/RATE - duration) > .02:
            raise ValueError('Unaligned vocal audio')
        return _features(wave, times, step, check)

    return VocalGrid(grid, shift, [r['events'] for r in rows], tracks, profiles)
