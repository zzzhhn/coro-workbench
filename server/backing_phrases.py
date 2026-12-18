"""Find sung counterlines without promoting a separated track to a second solo.

All times in the result are score beats. Observations are attached to the
specific lead attacks they accompany. The score editor can invalidate a
single phrase after an edit without abandoning evidence elsewhere.
"""
from __future__ import annotations

from dataclasses import dataclass
from collections import defaultdict
from itertools import combinations
from math import ceil

import numpy as np

from .backing_spectrum import BASE, FPS, TOP, read_tracks, salience

VERSION = 'sung-phrases-1'
_EPS = 1e-5


def _scale(key):
    key = key.strip().replace('♭', 'b').replace('♯', '#')
    if not key or key[0] not in 'ABCDEFG':
        return set()
    root = dict(C=0, D=2, E=4, F=5, G=7, A=9, B=11)[key[0]]
    root += {'b': -1, '#': 1}.get(key[1:2], 0)
    if key.endswith('m'):
        root += 3
    return {(root + degree) % 12 for degree in (0, 2, 4, 5, 7, 9, 11)}


def _end(n):
    return n['start'] + n['duration']


def _pitched(n):
    return (n.get('midi') is not None and n.get('vocalDelivery') != 'spoken'
            and n.get('velocity', 1) > 0 and n.get('duration', 0) > 0)


def _phrase(kind, notes, lead):
    a, b = notes[0]['start'], _end(notes[-1])
    anchors = [{k: n[k] for k in ('id', 'start', 'duration', 'midi')} for n in lead
               if n['start'] < b - _EPS and _end(n) > a + _EPS]
    return {'kind': kind, 'anchors': anchors, 'notes': notes}


def _pool(frames):
    # A sung vowel needs sustained support, but initial consonants and
    # unvoiced releases should not erase the middle of the note.
    return .20 * frames.max(axis=0) + .42 * frames.mean(axis=0) + .38 * np.percentile(frames, 67, axis=0)


@dataclass
class Evidence:
    period: float
    origin: float
    scale: set
    separated: np.ndarray
    shared: np.ndarray
    amplitude: np.ndarray

    def interval(self, start, duration):
        t = self.origin + start * self.period
        seconds = duration * self.period
        a = round(FPS * (t + min(.06, seconds * .24)))
        b = round(FPS * (t + seconds + min(.038, seconds * .06)))
        return slice(max(0, a), max(0, min(len(self.separated), b)))

    def support(self, n):
        """Vocal energy from the unsplit track counts only alongside the lead."""
        window = self.interval(n['start'], n['duration'])
        direct = self.separated[window]
        if len(direct) < 3 or not BASE <= n['midi'] <= TOP:
            return np.zeros(TOP - BASE + 1)
        shared = self.shared[window]
        both = np.minimum(shared, shared[:, n['midi'] - BASE, None])
        return _pool(np.maximum(direct, .74 * both))

    def release(self, n, pitch):
        """Cut a long silent tail at an eighth-note boundary, not a lead tie."""
        length = n['duration']
        if length < 1 or not BASE <= pitch <= TOP:
            return length
        while length >= 1:
            window = dict(n, start=n['start'] + length - .5, duration=.5)
            if self.support(window)[pitch - BASE] >= .24:
                break
            length -= .5
        if length < n['duration']:
            # Keep a clean release even when the lead has a notated breath.
            length = min(n['duration'], round((n['start'] + length) * 2) / 2 - n['start'])
        return length


def _partner(n, evidence, above):
    """Prefer a scale third. Require sound for chromatic thirds and wider motion."""
    weights = evidence.support(n)
    options = []
    for distance in (3, 4, 5, 7, 8, 9):
        midi = n['midi'] + (distance if above else -distance)
        if not 48 <= midi <= 76:
            continue
        support = float(weights[midi - BASE])
        if n['duration'] >= 1 and support < .35:
            # A shorter backing syllable can resolve and breathe while
            # the lead carries on. Do not stretch the cue over that gap.
            front = evidence.support(dict(n, duration=.5))[midi - BASE]
            if front >= .44 and support >= .16:
                support = float(front)
        if above and weights[midi - BASE - 12] > .42:
            # An octave partial from the lower harmony must not hire a
            # second singer. Octave doubling needs different evidence.
            continue
        if distance > 4 and support < .54:
            continue
        rank = support + .14 * (midi % 12 in evidence.scale) - .23 * (distance > 4)
        options.append((rank, support, midi))
    return max(options, default=(0., 0., 0))[1:]


def _repeats(lead, choices):
    """A matching five-syllable cell may clarify one weak pickup, never a silent verse."""
    cells = defaultdict(list)
    for i in range(len(lead) - 4):
        ns = lead[i:i + 5]
        if (not all(_pitched(n) for n in ns)
                or any(b['start'] - _end(a) > .5 for a, b in zip(ns, ns[1:]))):
            continue
        shape = tuple((n['midi'], round(24 * (n['start'] - ns[0]['start']))) for n in ns)
        cells[shape].append(i)
    hints = {}
    for starts in cells.values():
        if len(starts) < 2:
            continue
        for i in starts:
            window = choices[i:i + 5]
            if sum(q >= .35 for q, _ in window) < 2:
                continue
            for k, (q, _) in enumerate(window):
                if q >= .35 or (q < .08 and not (k == 0 and all(v >= .5 for v, _ in window[1:]))):
                    continue
                donors = []
                for j in starts:
                    if (abs(j - i) >= 5 and choices[j + k][0] >= .55
                            and sum(v >= .35 and choices[j + h][0] >= .35 and choices[j + h][1] == m
                                    for h, (v, m) in enumerate(window)) >= 2):
                        donors.append(choices[j + k][1])
                if donors and len(set(donors)) == 1:
                    hints[i + k] = donors[0]
    return hints


def _parallel(lead, evidence, above):
    """Follow several successive syllables. Bridge at most one weak interior attack."""
    result = []
    span = []
    weights = []
    tied = {n.get('tieTo') for n in lead}

    def close():
        while span and not span[-1]['observed']:
            span.pop()
            weights.pop()
        direct = sum(q >= .48 for q in weights) >= 3 and np.mean(weights) >= .48
        recurrent = (any(not n['observed'] for n in span)
                     and sum(q >= .4 for q in weights) >= 2 and np.mean(weights) >= .46)
        if len(span) >= 3 and (direct or recurrent) and len(set(n['midi'] for n in span)) >= 2:
            result.append(_phrase('parallel', list(span), lead))
        span.clear()
        weights.clear()

    choices = [_partner(n, evidence, above) if _pitched(n) else (0., 0) for n in lead]
    hints = _repeats(lead, choices)
    for i, n in enumerate(lead):
        if not _pitched(n) or n['duration'] * evidence.period < .16:
            close()
            continue
        support, midi = choices[i]
        inferred = i in hints
        if inferred:
            support, midi = .36, hints[i]
        if span and midi and not inferred and n['start'] - _end(span[-1]) <= .5:
            # If the lead drops under the other singer, following only
            # lower thirds jumps down an octave and back on the next word.
            left = span[-1]['midi']
            if abs(left - midi) >= 7 and i + 1 < len(lead):
                alt, across = _partner(n, evidence, not above)
                right = choices[i + 1][1]
                if (alt >= max(.35, .8 * support) and right and abs(across - left) <= 5 and
                        abs(across - right) <= 5 and abs(midi - right) >= 7):
                    support, midi = alt, across
            if abs(midi - left) == 6 and midi % 12 not in evidence.scale:
                # A bent third can light up two adjacent bins. Prefer a
                # supported step towards the key over an isolated tritone.
                alt = midi + (1 if left > midi else -1)
                q = evidence.support(n)[alt - BASE]
                if (48 <= alt <= 76 and alt % 12 in evidence.scale and
                        abs(n['midi'] - alt) in (3, 4) and q >= max(.5, .68 * support)):
                    support, midi = float(q), alt
        # A brief lead leap can cross a sustained answer. Look for the
        # neighbour's actual pitch rather than forcing the same interval.
        if span and support < .35 and i + 1 < len(lead) and choices[i + 1][0] >= .45:
            held = span[-1]['midi']
            right = choices[i + 1][1]
            if abs(n['midi'] - held) in (3, 4, 5, 7, 8, 9):
                match = evidence.support(n)[held - BASE]
                if held == right and match > .5:
                    support, midi = float(match), held
                elif (not inferred and match >= .12 and abs(held - right) <= 2 and
                      min(abs(held - midi), abs(midi - right)) >= 5 and n['duration'] <= .5):
                    support, midi, inferred = float(match), held, True
        if span and (n['start'] - _end(span[-1]) > .75 or
                     (n['start'] - _end(span[-1]) > .35 and span[-1]['duration'] >= 2) or
                     abs(span[-1]['midi'] - midi) > 9 or
                     ((support < .35 or inferred) and not span[-1]['observed'])):
            close()
        if not midi or support < .08 or (not span and support < .35):
            close()
            continue
        if n['id'] in tied:
            if not span or span[-1]['midi'] != midi:
                close()
                continue
            span[-1]['duration'] = _end(n) - span[-1]['start']
            continue
        span.append({'start': n['start'], 'midi': midi, 'duration': n['duration'],
                     'observed': support >= .35 and not inferred})
        weights.append(support)
    close()
    by_start = {n['start']: i for i, n in enumerate(lead)}
    for p in result:
        last = p['notes'][-1]
        index = by_start[last['start']]
        n = lead[index]
        if (n.get('lyric') or '').endswith('-') and index + 1 < len(lead):
            tail = lead[index + 1]
            # A word that ends in unison needs a release consonant. Only
            # complete a single attached syllable, never the next word.
            word = tail.get('lyric') or ''
            if (word.startswith('-') and not word.endswith('-') and _pitched(tail)
                    and 48 <= tail['midi'] <= 76 and abs(tail['midi'] - last['midi']) <= 7
                    and abs(tail['start'] - _end(last)) < _EPS and tail['duration'] <= 1
                    and tail['duration'] * evidence.period >= .16
                    and evidence.support(tail)[tail['midi'] - BASE] > .52):
                p['notes'].append({**{k: tail[k] for k in ('start', 'duration', 'midi')}, 'observed': False})
        else:
            last['duration'] = evidence.release(dict(n, duration=last['duration']), last['midi'])
        p.update(_phrase('parallel', p['notes'], lead))
    return result


def _runs(lead, evidence, through):
    """Look for a moving part against a stable vowel, not four bins of a held chord."""
    result = []
    pitches = [m for m in range(48, 77) if m % 12 in evidence.scale]
    # One new cue per beat. Use the local shape of the pitch peaks to
    # distinguish ternary and binary divisions, not the song title or genre.
    for beat in range(ceil(through)):
        sounding = [n for n in lead if n['start'] <= beat + _EPS and _end(n) >= beat + 1 - _EPS]
        if not sounding or not _pitched(sounding[0]):
            continue
        whole = evidence.separated[evidence.interval(beat, 1)]
        if len(whole) < 8 or np.sum(whole.max(axis=0) >= .55) < 3:
            continue
        candidates = []
        for divisions in (4, 3):
            step = 1 / divisions
            if step * evidence.period < .14 or beat + 4 * step > through + _EPS:
                continue
            times = [evidence.interval(beat + i * step, step) for i in range(-1, 5)]
            if any(len(evidence.separated[t]) < 2 for t in times[1:5]):
                continue
            power = np.array([evidence.amplitude[t].mean(axis=0) if len(evidence.amplitude[t])
                              else np.zeros(TOP - BASE + 1) for t in times])
            sal = np.array([_pool(evidence.separated[t]) for t in times[1:5]])
            for direction in (-1, 1):
                keys = pitches[::direction]
                for index in range(len(keys) - 3):
                    run = keys[index:index + 4]
                    col = np.array(run) - BASE
                    strength = sal[np.arange(4), col]
                    if min(strength) < .42 or strength.mean() < .64:
                        continue
                    amp = power[np.arange(1, 5), col]
                    before = power[np.arange(4), col]
                    after = power[np.arange(2, 6), col]
                    if (np.count_nonzero(amp > 1.4 * before) < 3
                            or np.count_nonzero(amp[:3] > 1.1 * after[:3]) < 2
                            or min(amp / (.01 + power[1:5].max(axis=1))) < .26):
                        continue
                    attack = (amp - before) / (amp + before + .01)
                    candidates.append((float(strength.mean() + .4 * attack.mean()), run, divisions))
        if not candidates:
            continue
        _, line, divisions = max(candidates)
        step = 1 / divisions
        # One more step or a return is a possible resolution. Only hold
        # the resolution as long as it remains audible in the split.
        at = beat + 4 * step
        last = line[-1]
        horizon = min(through, beat + 2)
        def supported(start, pitch):
            a = evidence.separated[evidence.interval(start, step)]
            return len(a) >= 2 and _pool(a[:, pitch - BASE]) >= .46
        if divisions == 4 and at + step <= horizon + _EPS:
            next_step = [p for p in pitches if abs(p - last) <= 2 and supported(at, p)]
            if next_step:
                strength = evidence.amplitude[evidence.interval(at, step)].mean(axis=0)
                pitch = max(next_step, key=lambda p: strength[p - BASE])
                if pitch != last and strength[pitch - BASE] >= .45 * max(strength):
                    line = line + [pitch]
                    at += step
        while at + step <= horizon + _EPS and supported(at, line[-1]):
            at += step
        # Avoid a spurious partial tuplet on the arrival. The first
        # three attacks are a complete triplet; the landing is ordinary.
        if divisions == 3:
            at = beat + max(1.5, round((at - beat) * 2) / 2)
        notes = [{'start': beat + i * step, 'duration': step, 'midi': pitch, 'observed': True}
                 for i, pitch in enumerate(line)]
        notes[-1]['duration'] = at - notes[-1]['start']
        if divisions == 3 and beat + 3 <= through:
            # A triplet often opens into a slower resolution. Verify the
            # next two scale steps independently on the eighth-note grid.
            scale = pitches if line[0] < line[-1] else pitches[::-1]
            base = scale.index(last)
            tail = scale[base:base + 3]
            times = [evidence.interval(beat + q, .5) for q in (2, 2.5)]
            landing = evidence.interval(beat + 1, 1)
            if (len(tail) == 3 and all(len(evidence.separated[t]) >= 3 for t in times)
                    and _pool(evidence.separated[landing][:, last - BASE]) >= .38
                    and all(_pool(evidence.separated[t][:, p - BASE]) >= .63 and
                            evidence.amplitude[t, p - BASE].max() >= .35 * evidence.amplitude[t].max()
                            for t, p in zip(times, tail[1:]))):
                notes[-1]['duration'] = 1.
                notes.extend({'start': beat + 2 + i * .5, 'duration': .5, 'midi': pitch, 'observed': True}
                             for i, pitch in enumerate(tail[1:]))
                at = beat + 3
        group = _phrase('turn', notes, lead)
        if (group['anchors'] and all(_pitched(n) for n in lead if beat < _end(n) and n['start'] < at - _EPS)
                and (not result or _end(result[-1]['notes'][-1]) <= beat + _EPS)):
            result.append(group)
    return result


def _held_under_turns(turns, lead, evidence):
    """A sustained inner voice can outlast a changing upper one.

    Require an independent peak in every half-beat, including the approach.
    Stop before the approaching line rubs against the sustained note.
    """
    result = []
    for turn in turns:
        start = turn['notes'][0]['start']
        stop = _end(turn['notes'][-1])
        if start < 1 or stop - start < 2:
            continue
        before = start - 1
        span = [n for n in lead if n['start'] < stop and _end(n) > before]
        if not span or not all(map(_pitched, span)):
            continue
        windows = [evidence.interval(t, .5) for t in np.arange(before, stop - .49, .5)]
        if any(len(evidence.separated[t]) < 3 for t in windows):
            continue
        support = np.stack([evidence.separated[t].mean(axis=0) for t in windows])
        energy = np.stack([evidence.amplitude[t].mean(axis=0) for t in windows])
        ratio = energy / np.maximum(.01, energy.max(axis=1, keepdims=True))
        voices = span + [n for other in turns for n in other['notes']
                         if n['start'] < stop and _end(n) > before]
        choices = []
        for k in np.flatnonzero((support[0] > .65) & (ratio[0] > .4)):
            midi = int(k + BASE)
            if not 48 <= midi <= 76 or midi % 12 not in evidence.scale:
                continue
            count = 0
            for j in range(len(windows)):
                t = before + .5 * j
                if (support[j,k] < .64 or ratio[j,k] < .4
                        or any(abs(n['midi'] - midi) in (0, 1, 12, 13)
                               and min(_end(n), t + .5) - max(n['start'], t) > _EPS for n in voices)):
                    break
                count += 1
            # Round down to the last complete beat. Avoid an orphaned
            # sixteenth or a false reattack at the end of a turn.
            if count >= 6:
                choices.append((count, float(support[:count,k].mean()), midi))
        if choices:
            count, _, midi = max(choices)
            note = dict(start=before, duration=count//2, midi=midi, observed=True)
            result.append(_phrase('swell', [note], lead))
    return result


def _vowel_pairs(phrase, lead, evidence):
    """Recover a lower moving line behind a group vowel, including a voice exchange.

    The loudest pitch may hop between the two singers. Separate them by
    register only after finding a sustained group of simultaneous attacks.
    """
    by_start = {n['start']: n for n in lead}
    added = []
    pairs = []

    def finish():
        while pairs and pairs[-1][-1] < .42:
            pairs.pop()
        if (len(pairs) >= 3 and sum(q >= .55 for _, _, q in pairs) >= 2 and
                len({min(n['midi'], pitch) for n, pitch, _ in pairs}) >= 2 and
                all(abs(min(a['midi'], x) - min(b['midi'], y)) <= 5 and
                    abs(max(a['midi'], x) - max(b['midi'], y)) <= 5
                    for (a, x, _), (b, y, _) in zip(pairs, pairs[1:]))):
            lower = []
            for n, pitch, q in pairs:
                other = dict(n, midi=pitch, observed=q >= .42)
                if pitch > n['midi']:
                    lower.append(n.copy())
                    n.update(other)
                else:
                    lower.append(other)
            added.append(_phrase('parallel', lower, lead))
        pairs.clear()

    for n in phrase['notes']:
        s = by_start[n['start']]
        lyric = (s.get('lyric') or '').strip().casefold().strip('—-')
        if (n['duration'] < .75 or not n['observed'] or
                (lyric and not all(c in 'ahoumw' for c in lyric))):
            finish()
            continue
        if pairs and n['start'] - _end(pairs[-1][0]) > .125:
            finish()
        window = evidence.interval(n['start'], n['duration'])
        if len(evidence.separated[window]) < 3:
            finish()
            continue
        direct, shared = (_pool(x[window]) for x in (evidence.separated, evidence.shared))
        pitches = []
        for m in range(48, 77):
            if (m % 12 not in evidence.scale or abs(m - n['midi']) not in (3, 4, 5, 7, 8, 9)
                    or abs(m - s['midi']) not in (3, 4, 5, 7, 8, 9)):
                continue
            q = direct[m - BASE]
            if q >= .42 or (pairs and q >= .2 and shared[m - BASE] >= .4 and pairs[-1][-1] >= .55):
                pitches.append((float(q), m))
        if pitches:
            q, pitch = max(pitches)
            pairs.append((n, pitch, q))
        else:
            finish()
    finish()
    return added


def _swells(lead, evidence, through, occupied):
    """A small choir can enter independently in the middle of a lead vowel.

    Require a quiet approach, simultaneous independent pitches, and a
    second, moving sonority. A guitar decay or a held partial is insufficient.
    """
    def dyad(beat):
        t = evidence.interval(beat, 1)
        if len(evidence.separated[t]) < 5:
            return None
        direct, amp = _pool(evidence.separated[t]), evidence.amplitude[t].mean(axis=0)
        solo = [n['midi'] for n in lead if min(_end(n), beat + 1) - max(n['start'], beat) >= .375]
        possible = []
        for k in range(48 - BASE, 77 - BASE):
            if (direct[k] < .66 or amp[k] < .43 * max(amp)
                    or np.mean(evidence.separated[t, k] > .42) < .35
                    or any(abs(k + BASE - m) in (1, 12, 13) for m in solo)):
                continue
            possible.append(k)
        pairs = [(amp[i] * amp[j], i + BASE, j + BASE) for i, j in combinations(possible, 2)
                 if j - i in (3, 4, 5, 7, 8, 9)]
        return max(pairs)[1:] if pairs else None

    result = []
    for n in lead:
        if not _pitched(n) or n['duration'] < 1.:
            continue
        for beat in range(ceil(n['start']), ceil(_end(n) - .5)):
            if (beat + 2 > through or
                    any(not _pitched(v) and _end(v) > beat and v['start'] < beat + 2 for v in lead) or
                    any(p['notes'][0]['start'] < beat + 1 and _end(p['notes'][-1]) > beat
                        for p in occupied + result)):
                continue
            before = evidence.separated[evidence.interval(beat - 1, 1)]
            if len(before) < 4 or _pool(before).max() > .42:
                continue
            first, last = dyad(beat), dyad(beat + 1)
            if not first or not last or first == last or max(abs(a - b) for a, b in zip(first, last)) > 5:
                continue
            for a, b in zip(first, last):
                notes = [dict(start=beat, midi=a, observed=True, duration=1)]
                if not any(m['start'] < beat + 2 and _end(m) > beat + 1 and m['midi'] == b
                           for p in occupied for m in p['notes']):
                    if a == b:
                        notes[0]['duration'] = 2
                    else:
                        notes.append(dict(start=beat + 1, midi=b, observed=True, duration=1))
                    tail = beat + 2
                    if tail + .5 <= through:
                        t = evidence.interval(tail, .5)
                        clear = not any(v['start'] < tail + .5 and _end(v) > tail and
                                        (not _pitched(v) or abs(b - v['midi']) in (1, 13)) for v in lead)
                        if clear and len(evidence.separated[t]) and _pool(evidence.separated[t, b - BASE]) >= .54:
                            notes[-1]['duration'] += .5
                result.append(_phrase('swell', notes, lead))
    return result


def decode(project, tracks, *, through_beat=None):
    """Build optional observations, never rewriting the solo or the audible guide."""
    lead_parts = [p for p in project['parts'] if p.get('role') == 'lead']
    if len(lead_parts) != 1 or project.get('timeSignature') != [4, 4]:
        return None
    lead = sorted((n for n in lead_parts[0]['notes'] if n.get('midi') is not None),
                  key=lambda n: n['start'])
    if not lead or any(_end(n) > nxt['start'] + _EPS for n, nxt in zip(lead, lead[1:])):
        return None
    grid = project['source']['analysis']['rhythm']
    origin, period = grid['offsetSeconds'], 60 / grid['bpm']
    separated, shared = salience(**{key: value for key, value in tracks.items()
                                   if key not in ('residual', 'width')})
    through = min(through_beat if through_beat is not None else project['measures'] * 4,
                  (len(separated) / FPS - origin) / period)
    evidence = Evidence(period, origin, _scale(project['key']), separated, shared, tracks['backing'])
    lead = [n for n in lead if _end(n) <= through + _EPS]
    turns = _runs(lead, evidence, through)
    parallel = []
    for above in (False, True):
        for p in _parallel(lead, evidence, above):
            if any(p['notes'][0]['start'] < _end(t['notes'][-1]) and
                   t['notes'][0]['start'] < _end(p['notes'][-1]) for t in turns):
                continue
            parallel.append(p)
    inner = [other for p in parallel for other in _vowel_pairs(p, lead, evidence)]
    lines = turns + parallel + inner + _held_under_turns(turns, lead, evidence)
    phrases = sorted(lines + _swells(lead, evidence, through, lines), key=lambda p: p['notes'][0]['start'])
    result = {'version': VERSION, 'partId': lead_parts[0]['id'], 'phrases': phrases}
    if 'residual' in tracks and 'width' in tracks:
        from .instrumental_figures import figures
        cues = figures(lead, tracks['residual'], tracks['width'], origin, period, through)
        if cues:
            result['figures'] = cues
    if not phrases and 'figures' not in result:
        return None
    return result


def analyze(project, **inputs):
    return decode(project, read_tracks(**inputs))
