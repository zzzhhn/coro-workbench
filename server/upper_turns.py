"""Short upper gestures audible above a separately moving tune.

These are cues to *write* a descant. A partly pitched bend is not an
independent singer attribution. Never put these on the transcribed staff
or give them the privileges of stereo-verified duet events.
"""
from __future__ import annotations

import numpy as np

from .backing_spectrum import BASE, FPS, TOP


def _support(melody, tracks, contours, origin, beat, floor):
    high = contours['lead']
    frames = np.arange(len(high))
    low = np.zeros(len(frames))
    for n in melody:
        if n.get('vocalDelivery') or n.get('origin') == 'manual':
            continue
        a, b = [int(np.ceil((origin+x*beat)*FPS-1e-6)) for x in (n['start'], n['start']+n['duration'])]
        low[max(a, 0):max(b, 0)] = n['midi']
    key = np.where(np.isfinite(high), np.rint(high), 0)
    interval = key-low
    eligible = (low >= BASE) & (key <= TOP) & (interval >= 2) & (interval < 24)

    def levels(pitch, *names):
        col = np.clip(pitch.astype(int)-BASE, 0, TOP-BASE)
        return (tracks[name][frames, col] for name in names)

    upper, leak, vox, mix, rest = levels(key, 'lead', 'backing', 'vocals', 'original', 'residual')
    supported = (eligible & (upper > floor) & (upper >= .35*leak) & (upper >= .30*rest)
                 & (vox >= np.maximum(.55*floor, .2*upper)) & (mix >= .42*floor))
    lower, spill, sung, raw = levels(low, 'backing', 'lead', 'vocals', 'original')
    together = (supported & (lower > floor) & (sung >= .5*floor) & (raw >= .3*floor)
                & ((abs(contours['backing']-low) < .85) | (lower > 1.6*spill)))
    # An octave or a third partial cannot establish the second voice.
    return supported, together, together & ~np.isin(interval, [12, 19])


def upper_turns(melody, guides, tracks, contours, origin, beat, floor, check):
    if ('residual' not in tracks or tracks['residual'].shape != tracks['lead'].shape
            or not .35 <= beat <= .91 or not guides):
        return []
    supported, together, separate = _support(melody, tracks, contours, origin, beat, floor)
    high = contours['lead']
    groups, run = [], []

    def flush():
        # No interpolation across missing attacks. A phrase needs multiple
        # independent pitch centres in the original and both vocal stems.
        distinct = [n for n in run if n['independentFrames']]
        if (len(run) >= 3 and len({n['midi'] for n in distinct}) >= 2
                and sum(n['independentFrames'] for n in distinct) >= 6):
            groups.append(list(run))
        run.clear()

    for i, note in enumerate(guides):
        if i % 64 == 0:
            check()
        a, b = [note[k]/1000 for k in ('sourceStartMs', 'sourceEndMs')]
        if note.get('vocalDelivery') or not .15 <= (b-a)/beat <= 2:
            flush()
            continue
        left, right = (max(0, int(np.ceil(t*FPS-1e-6))) for t in (a, b))
        frames = np.arange(left, min(right, len(high)))
        # The decoder may name the start or the tip of a semitone slide.
        near = frames[abs(high[frames]-note['midi']) <= 1.5]
        body = near[supported[near]]
        apart = int(separate[body].sum())
        if (len(body) < max(2, .15*len(frames)) or (not apart and together[body].sum() < 3)):
            flush()
            continue
        centre = np.median(high[near])
        pitch = round(centre) if abs(note['midi']-centre) > .85 else note['midi']
        # Round a vowel, allowing at most one sixteenth before and a
        # short consonant after sounding frames. Retain the raw interval.
        start = round(4*(max((a-origin)/beat-.06, (body[0]/FPS-origin)/beat-.25)))/4
        end = round(4*(min((b-origin)/beat-.06, (body[-1]/FPS-origin)/beat+.35)))/4
        if start < 0 or end <= start or min(b, origin+end*beat) <= max(a, origin+start*beat):
            flush()
            continue
        if run:
            last = run[-1]
            gap = start-last['start']-last['duration']
            if not 0 <= gap <= .5 or abs(pitch-last['midi']) > 5 or end-run[0]['start'] > 8:
                flush()
        run.append(dict(id=note['id'], start=start, duration=end-start, midi=pitch,
                        sourceStartMs=note['sourceStartMs'], sourceEndMs=note['sourceEndMs'],
                        supportFrames=len(body), independentFrames=apart))
    flush()
    return groups
