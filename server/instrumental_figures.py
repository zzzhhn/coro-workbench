"""Non-vocal gestures a choir can interpret. No new instrument or singer track."""
from __future__ import annotations

from collections import defaultdict

import numpy as np

from .backing_spectrum import BASE, FPS


def _ripples(thirds, floor):
    """Two consecutive triplets rolling through one chord in the same direction.

    Repetition is an independent check on the pulse and the intervals. A
    held chord, or several notes ringing on from one stroke, cannot qualify.
    """
    groups = defaultdict(list)
    for offset in range(0, len(thirds) - 5, 3):
        current = thirds[offset:offset+6]
        before = thirds[max(0, offset - 1):offset+5]
        if not offset:
            before = np.vstack((np.zeros_like(current[0]), before))
        arrivals = current - before
        strong = (current > floor) & (arrivals > .4 * current)
        # Search only the strongest new partials, allowing one quiet inside
        # note if another occurrence establishes all six onsets clearly.
        seeds = np.flatnonzero(strong[0])
        for start in seeds:
            for direction in (-1, 1):
                paths = [(int(start),)]
                for i in range(1, 6):
                    paths = [path + (m,) for path in paths
                             for m in (path[-1] + direction*d for d in (3,4,5))
                             if 0 <= m < current.shape[1] and current[i,m] > floor and
                             (strong[i,m] or (i < 5 and current[i,m] > before[i,m] * 1.08)) and
                             len({k % 12 for k in (*path,m)}) <= 4]
                    if not paths:
                        break
                for path in paths:
                    count = sum(bool(strong[i,m]) for i,m in enumerate(path))
                    if count < 5 or min(path) + BASE < 53:
                        continue
                    energy = sum(float(arrivals[i,m]) for i,m in enumerate(path))
                    groups[tuple(n + BASE for n in path)].append((offset//3, count, energy))
    chosen = {}
    for pitches, events in groups.items():
        if (len(events) < 2 or events[-1][0] - events[0][0] < 4 or not any(k == 6 for _,k,_ in events)):
            continue
        for beat, _, energy in events:
            if beat not in chosen or chosen[beat][0] < energy:
                chosen[beat] = (energy, pitches)
    return [(t, {'kind':'roll', 'pitches':list(pitches)}) for t, (_,pitches) in chosen.items()]


def _upper(spectrum):
    # Pitch classes, not registers. A violin, a sung vowel and their
    # upper partials can each place the loudest peak an octave too high.
    return np.array([max(spectrum[(i + 60 - BASE)::12]) for i in range(12)])


def _answers(levels, halves, lead):
    """Repeated vocal material develops a new, sustained high side texture.

    Report its entry and available pitch colours, NOT individual string notes
    or a second vocal take. No response merely for a louder chorus.
    """
    by_melody = defaultdict(list)
    for n in lead:
        by_melody[int(n['start']//4)].append(n)
    similar = defaultdict(list)
    for bar, notes in by_melody.items():
        if len(notes) < 3 or 8*bar+8 > len(levels):
            continue
        contour = tuple((round(n['start']%4 * 4), n['midi']) for n in notes[:3])
        similar[contour].append(bar)
    floor = max(.01, float(np.median(levels)))
    events = []
    for bars in similar.values():
        for bar in bars:
            sequence = levels[bar*8:bar*8+8]
            beat = int(np.argmax(sequence)) // 2
            if beat > 2:
                continue
            t = 4*bar + beat
            elsewhere = [levels[i*8+beat*2:i*8+beat*2+4] for i in bars if i+2 <= bar]
            if not elsewhere:
                continue
            reference = np.median(elsewhere, axis=0)
            frame = sequence[2*beat:2*beat+4]
            if (frame.max() < 2.6 * floor or frame.max() < 1.85 * max(floor,reference.max()) or
                    np.median(frame) < 1.5 * max(floor, np.median(reference)) or
                    min(frame) < .82 * floor):
                continue
            colours, sustained = [], []
            for s in (2*t, 2*t+2):
                spectrum = halves[s:s+2].mean(axis=0)
                power = _upper(spectrum)
                colours.append([i for i in sorted(range(12), key=lambda i: -power[i])[:5]
                                if power[i] > .045 * max(spectrum)])
                # A fleeting high partial may colour the first voice. A
                # supporting part needs the pitch class in both half beats.
                common = np.minimum(_upper(halves[s]), _upper(halves[s+1]))
                sustained.append([i for i in colours[-1] if common[i] > max(.12, .2 * max(power))])
            if len(colours) == 2 and all(colours):
                cue = {'kind': 'answer', 'colours': colours}
                # A peak may already have arrived on the preceding upbeat.
                # Require the change in width *and* two different dominant
                # colours leading into the measured crest. Loudness alone
                # cannot justify an earlier entrance.
                if (beat and levels[2*t-1] > .65 * frame.max()
                        and levels[2*t-1] > 1.7 * max(floor, levels[2*t-2])):
                    left, right = map(_upper, halves[2*t-2:2*t])
                    a, b = int(left.argmax()), int(right.argmax())
                    if (a != b == colours[0][0] and b != colours[1][0]
                            and all(max(x) > max(.12, 1.25 * np.partition(x, -2)[-2]) for x in (left, right))):
                        cue['approach'] = a
                if 'approach' not in cue and all(len(row) >= 2 for row in sustained):
                    cue['sustained'] = sustained
                events.append((t, cue))
    # Require a family of responses on the same subdivision, not an isolated
    # crash or tambourine. The arranger decides what fits the available voices.
    return [(t, cue) for t, cue in events if any(0 < abs(t-u) <= 8 and (t-u)%4 == 0 for u,_ in events)]


def figures(lead, residual, width, origin, period, through):
    if period * FPS < 10 or through < 4:
        return []
    def pools(size, matrix, stat):
        times = np.rint(FPS * (origin + np.arange(int(through*size)+1)*period/size)).astype(int)
        times = np.clip(times, 0, len(matrix))
        return np.array([stat(matrix[a:b],axis=0) if a<b else np.zeros_like(matrix[0])
                         for a,b in zip(times,times[1:])])
    bed = pools(1,residual,np.mean)
    floor = max(.12, .10 * float(np.percentile(bed.max(axis=1),85)))
    rolls = _ripples(pools(3,residual,np.mean), floor)
    answers = _answers(pools(2, width, np.median), pools(2, residual, np.mean), lead)
    result = []
    for beat, cue in sorted(rolls + answers, key=lambda item: item[0]):
        if result and result[-1]['start'] + 2 > beat:
            continue
        if result and result[-1]['start'] + 2 > beat - 1:
            cue.pop('approach', None)
        start = beat - (1 if 'approach' in cue else 0)
        here = [n for n in lead if n['start'] < beat+2 and n['start']+n['duration'] > start]
        if not here or any(n.get('vocalDelivery') == 'spoken' or not n.get('velocity',1) for n in here):
            continue
        result.append({**cue,'start':beat,
                       'anchors':[{k:n[k] for k in ('id','start','duration','midi')} for n in here]})
    return result
