"""Find contrary motion under genuinely synchronous attacks.

A second melody can share all of the consonants with the first. The note
model can then borrow the other singer's pitch or one of its partials. Keep
both independent onset clocks, and test two fundamentals on the same vowel.
"""
from __future__ import annotations

import numpy as np

from .backing_spectrum import BASE, TOP, FPS, backing_contour, pitch_at, sustained_100hz
from .separator_stems import file_sha256
from .storage import read_json

VERSION = 'contrary-voices-1'


def joint_contours(directory, count):
    folder = directory/'branch-scores'
    path = folder/'vocals-fcpe.npz'
    if file_sha256(path) != read_json(folder/'notation.json').get('contourSha256'):
        raise ValueError('Stale foreground contour')
    times = np.arange(count * 100 // FPS) / 100
    with np.load(path, allow_pickle=False) as front:
        return pitch_at(front, times), pitch_at(backing_contour(directory), times)


def _word(m, front, guide, tracks, curves, floor, origin, beat):
    if (not front or not guide or m.get('origin') != 'transcribed' or m.get('lyric')
            or any(n.get('vocalDelivery') or n.get('slurTo') or n.get('tieTo') for n in (m, front, guide))
            or m['midi'] != front['midi'] or not BASE <= m['midi'] <= TOP
            or not .12 <= guide['duration'] * beat <= .55 or guide['duration'] > m['duration']):
        return
    a, b = guide['sourceStartMs'], guide['sourceEndMs']
    at = origin + guide['start'] * beat
    left, right = max(a, front['sourceStartMs']), min(b, front['sourceEndMs'])
    length = guide['duration']*beat
    if (a < 0 or b > 10*len(curves[0]) or right-left < 90 or abs(a-front['sourceStartMs']) > 55
            or abs(a/1000-at) > .065
            or min(b/1000, at+length)-max(a/1000, at) < .4*max(length, (b-a)/1000)):
        return
    # Count simultaneous fundamental evidence at 100 Hz, not resampled
    # copies of a 25 Hz peak. Do not bridge gaps in either contour.
    lo, hi = (int(np.ceil(t/10)) for t in (a, b))
    lead, other = (c[lo:hi] for c in curves)
    voiced = other[np.isfinite(other)]
    if len(voiced) < 5:
        return
    pitch = round(float(np.median(voiced)))
    if not BASE <= pitch <= TOP or not 2 <= abs(pitch-m['midi']) <= 10:
        return
    clear = abs(other-pitch) < .65
    times = np.arange(lo, hi)*10
    shared = (times >= left) & (times < right) & (abs(lead-m['midi']) <= .85)
    if (clear.sum() < max(5, .7*len(voiced)) or not sustained_100hz(clear, .05)
            or not sustained_100hz(clear & shared, .04)):
        return
    idx = np.arange(int(np.ceil(a*FPS/1000)), int(np.ceil(b*FPS/1000)))
    key = pitch-BASE
    branch = tracks['backing'][idx, key]
    supported = ((branch >= floor) & (branch > 1.7*tracks['lead'][idx, key])
                 & (tracks['original'][idx, key] >= floor) & (tracks['vocals'][idx, key] >= floor))
    if 'instrument' in tracks:
        supported &= branch > tracks['instrument'][idx, key]
    key = m['midi']-BASE
    paired = (supported & (idx*1000 >= left*FPS) & (idx*1000 < right*FPS)
              & (tracks['lead'][idx, key] > np.maximum(floor, tracks['backing'][idx, key]))
              & (tracks['vocals'][idx, key] > floor) & (tracks['original'][idx, key] > floor))
    if supported.sum() < max(3, len(idx)*.5) or paired.sum() < 2:
        return
    return dict(id='contrary-'+guide['id'], start=guide['start'], duration=guide['duration'], midi=pitch,
                sourceStartMs=a, sourceEndMs=b, supportFrames=int(supported.sum()), pairedFrames=int(paired.sum()))


def contrary_runs(melody, pair, tracks, curves, floor, origin, beat, check):
    """Require two opposite steps on a continuous run, not just thirds."""
    front, back = ({n['start']: n for n in pair[side]} for side in ('lead', 'backing'))
    run = []

    def finish():
        if len(run) >= 4:
            motion = np.diff([(m['midi'], n['midi']) for m, n in run], axis=0)
            if np.count_nonzero(motion[:, 0] * motion[:, 1] < 0) >= 2:
                yield [n for _, n in run]
        run.clear()

    for i, m in enumerate(melody):
        if i % 64 == 0:
            check()
        t = m['start']
        word = _word(m, front.get(t), back.get(t), tracks, curves, floor, origin, beat)
        if not word:
            yield from finish()
            continue
        if run:
            prev, last = run[-1]
            g = t-last['start']-last['duration']
            a, b = m['midi']-prev['midi'], word['midi']-last['midi']
            if (g < 0 or g*beat > .45 or a*b > 0 or max(abs(a), abs(b)) > 5
                    or last['sourceEndMs'] > word['sourceStartMs'] or len(run) == 32):
                yield from finish()
        run.append((m, word))
    yield from finish()
