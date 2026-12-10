#!/usr/bin/env python3
"""Offline experiment: use a known guide to select observed mixture pitches, not to identify a singer."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from scipy.signal import find_peaks


def clock(values, name):
    values = np.asarray(values, dtype=float)
    if values.ndim != 1 or not len(values) or not np.all(np.isfinite(values)) or np.any(np.diff(values) <= 0):
        raise ValueError(f'{name} must be a nonempty increasing clock')
    return values


def map_performance_time(query, mixture_bars, guide_bars):
    query = clock(query, 'query')
    mixture_bars = clock(mixture_bars, 'mixture bar starts')
    guide_bars = clock(guide_bars, 'guide bar starts')
    if len(mixture_bars) < 2 or len(mixture_bars) != len(guide_bars):
        raise ValueError('Need the same two or more corresponding bar lines in both performances')
    if query[0] < mixture_bars[0] or query[-1] > mixture_bars[-1]:
        raise ValueError('Cannot extrapolate beyond known bar times')
    return np.interp(query, mixture_bars, guide_bars)


def nearest(t, q):
    right = np.clip(np.searchsorted(t, q), 0, len(t)-1)
    left = np.maximum(right-1, 0)
    return np.where(abs(t[right]-q) < abs(t[left]-q), right, left)


def guided_f0(mix_clock, salience, frequencies, guide_clock, guide_f0, activation, query, guide_query):
    mix_clock, guide_clock = clock(mix_clock, 'mixture'), clock(guide_clock, 'guide')
    query, guide_query = clock(query, 'query'), clock(guide_query, 'mapped query')
    frequencies = clock(frequencies, 'frequency bins')
    guide_f0, activation, salience = map(np.asarray, (guide_f0, activation, salience))
    if (len(query) != len(guide_query) or guide_f0.shape != guide_clock.shape or activation.shape != guide_clock.shape
            or salience.shape != (len(frequencies), len(mix_clock)) or frequencies[0] <= 0 or len(frequencies) < 3
            or not np.isfinite(salience).all() or np.any(salience < 0) or np.any(salience > 1)):
        raise ValueError('Mismatched or invalid pitch salience and frame clocks')
    pitches = 69 + 12 * np.log2(frequencies / 440.)
    guide_index = nearest(guide_clock, guide_query)
    f0, strength = guide_f0[guide_index], activation[guide_index]
    reliable = (np.isfinite(f0) & (f0 > 0) & np.isfinite(strength) & (strength >= .65)
                & (abs(guide_clock[guide_index] - guide_query) <= .012)
                & (guide_query >= guide_clock[0]) & (guide_query <= guide_clock[-1]))
    guide = np.full(len(query), np.nan)
    guide[reliable] = 69 + 12 * np.log2(f0[reliable] / 440.)
    guided = np.full(len(query), np.nan)
    strongest = np.full(len(query), np.nan)
    candidates = np.full((len(query), 4), np.nan)
    for i, frame in enumerate(nearest(mix_clock, query)):
        if query[i] < mix_clock[0] or query[i] > mix_clock[-1] or abs(mix_clock[frame] - query[i]) > .012:
            continue
        col = salience[:, frame]
        ix = find_peaks(col)[0]
        ix = ix[(pitches[ix] >= 36) & (pitches[ix] <= 88) & (col[ix] >= max(.2, .15 * col.max()))]
        ranked = sorted(ix, key=lambda k: (-col[k], pitches[k]))[:4]
        if not ranked:
            continue
        peaks = pitches[ranked]
        candidates[i, :len(peaks)] = peaks
        strongest[i] = peaks[0]
        # The guide can choose an observed peak or abstain. It never supplies a missing mixture pitch.
        nearby = peaks[abs(peaks - guide[i]) <= 1.5]
        if len(nearby):
            guided[i] = nearby[np.argmin(abs(nearby - guide[i]))]
    return {'guidedMidi': guided, 'strongestMidi': strongest, 'guideMidi': guide, 'candidatesMidi': candidates,
            'claimsSingerIdentity': False}


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mixture', required=True, type=Path, help='Cuesta/HCQT NPZ: times, freqs, salience')
    parser.add_argument('--guide', required=True, type=Path, help='Separate performance FCPE NPZ: time, f0, activation')
    parser.add_argument('--clocks', required=True, type=Path, help='JSON common bar lines in original recording seconds')
    parser.add_argument('--output', required=True, type=Path, help='New JSON file, never a project file')
    args = parser.parse_args()
    timing = json.loads(args.clocks.read_bytes())
    bars = clock(timing['mixtureBars'], 'mixture bar starts')
    if len(bars)<2 or bars[-1]-bars[0]>600:
        raise ValueError('Choose an excerpt of at most 600 seconds bounded by two bar lines')
    query = np.arange(bars[0], bars[-1]-1e-6, .020)
    guide_query = map_performance_time(query, bars, timing['guideBars'])
    with np.load(args.mixture, allow_pickle=False) as mix, np.load(args.guide, allow_pickle=False) as guide:
        pitches = guided_f0(mix['times']+timing['mixtureOrigin'], mix['salience'], mix['freqs'],
                            guide['time']+timing['guideOrigin'], guide['f0'], guide['activation'], query, guide_query)
    def numeric(x):
        return np.where(np.isfinite(x), x.astype(object), None).tolist()
    result = {'version':'guide-observed-peaks-1', 'inputSha256':{name:digest(getattr(args, name)) for name in ('mixture','guide','clocks')},
              'time':query.tolist(), 'guideTime':guide_query.tolist(),
              **{key:numeric(value) if isinstance(value,np.ndarray) else value for key,value in pitches.items()}}
    encoded = json.dumps(result, allow_nan=False, separators=(',', ':'))
    with args.output.open('x', encoding='utf-8') as f:
        f.write(encoded+'\n')


if __name__ == '__main__':
    main()
