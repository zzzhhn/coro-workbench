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


def stacked_turns(melody, tracks, origin, beat, floor, scale, check):
    """Look above a sung line when the monophonic guide may follow a lower part.

    Stay on the singer's attacks. Require both a separate fundamental and
    partial in the backing and unsplit vocals. Never interpolate a missing
    attack, or infer an upper pitch from the chord or the interval alone.
    """
    names = ('lead', 'vocals', 'backing', 'original', 'instrument')
    if not scale or not all(k in tracks for k in names):
        return []
    lead, vocals, backing, mix, instruments = (tracks[k] for k in names)
    if any(tracks[k].shape != (len(lead), TOP-BASE+1) for k in names):
        return []
    groups, run = [], []

    def flush():
        if (len(run) >= 3 and len({n['midi'] for n in run}) >= 2
                and sum(n['independentFrames'] for n in run) >= 6):
            groups.append(run.copy())
        run.clear()

    for index, n in enumerate(melody):
        if index % 64 == 0:
            check()
        pitch, start, length = n['midi'], n['start'], n['duration']
        if (n.get('origin') != 'transcribed' or n.get('vocalDelivery') or not BASE <= pitch <= TOP
                or start*4 % 1 or length*4 % 1 or not .25 <= length <= 2):
            flush()
            continue
        stop = start+length
        a = max(0, round((origin+start*beat+min(.06, length*beat*.24))*FPS))
        b = min(len(lead), round((origin+stop*beat)*FPS))
        if b-a < 2:
            continue
        lead_live = (lead[a:b, pitch-BASE] > floor) & (vocals[a:b, pitch-BASE] > floor)
        best = None
        for m in range(max(BASE+12, pitch+2), min(pitch+10, TOP-11)):
            if m % 12 not in scale:
                continue
            i = m-BASE
            u = backing[a:b, i]
            mask = (lead_live & (u > .75*floor) & (u > 1.2*lead[a:b, i])
                    & (u > 1.4*backing[a:b, i-12]) & (mix[a:b, i] > .55*floor)
                    & (vocals[a:b, i] > .6*floor) & (u > instruments[a:b, i]))
            support = int(mask.sum())
            if support < max(2, .4*(b-a)):
                continue
            partial = backing[a:b, i+12]
            independent = int((mask & (partial > .6*floor) & (vocals[a:b, i+12] > .5*floor)).sum())
            strength = np.sqrt(u[mask].sum()*partial[mask].sum())/(b-a)
            if independent >= 2 and strength >= floor and (not best or strength > best[0]):
                best = strength, m, support, independent
        if not best:
            continue
        _, m, support, independent = best
        if run and (not 0 <= start-run[-1]['start']-run[-1]['duration'] <= .5
                    or abs(m-run[-1]['midi']) > 5 or stop-run[0]['start'] > 8):
            flush()
        note = dict(id='stack-'+n['id'], midi=m, start=start, duration=length,
                    sourceStartMs=a*1000//FPS, sourceEndMs=b*1000//FPS,
                    supportFrames=support, independentFrames=independent)
        # A fresh syllable below a held vowel isn't another soprano attack.
        # Split a repeated pitch only on a release and return in both stems.
        if run and run[-1]['midi'] == m and start == run[-1]['start']+run[-1]['duration']:
            boundary = round((origin+start*beat)*FPS)
            def separated(bank):
                span = bank[max(0, boundary-3):boundary+3, m-BASE]
                if len(span) != 6:
                    return False
                shoulder = min(max(span[:2]), max(span[-2:]))
                return shoulder > 2*floor and min(span[2:4]) < .5*shoulder
            if separated(backing) and separated(vocals):
                note['reattack'] = True
        run.append(note)
    flush()
    return groups
