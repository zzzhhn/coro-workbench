"""Sung-note spelling on the original recording clock.

The two foreground decodes in a ballad can both follow a scoop into its
neighbour. Find the articulation in the mix and the arrival in the voiced
frames. Keep the original attacks in the receipt, including a turn when it
belongs to the same word. This pass precedes ownership and response anchors.
"""

from __future__ import annotations

from collections import Counter
import math

import numpy as np

from . import sung_edges, vocal_grid
from .lead_recovery import _rows

VERSION = 'sung-phrasing-8'


def _end(n):
    return n['start'] + n['duration']


def _common(notes):
    """Prefer a repeatedly held centre over the tip of a passing slide."""
    beats = Counter()
    for n in notes:
        if not n.get('vocalDelivery'):
            beats[n['midi'] % 12] += min(1.0, n['duration'])
    ranked = beats.most_common(7)
    return {i for i, weight in ranked if weight >= sum(beats.values()) * 0.025}


def _level(field, note):
    i = round(4 * note['start'])
    return field.activity[:2, i].min(), field.novel[:2, i].min()


def _linked(notes):
    return {name for n in notes for link in ('tieTo', 'slurTo') if link in n for name in (n['id'], n[link])}


def _plain_take(field, notes, clock):
    if not _rows((notes, clock)):
        return False
    for n, r in zip(notes, clock, strict=True):
        if (
            n['id'] != r['noteId']
            or r.get('wordId') is not None
            or n.get('velocity', 1) <= 0
            or any(n.get(k) for k in ('tieTo', 'locked', 'ornament', 'graceBefore', 'sourceTuplet', 'tuplet'))
        ):
            return False
        for key, at in (('scoreStartSeconds', n['start']), ('scoreEndSeconds', _end(n))):
            if not abs(field.t[0] + at * field.step * 4 - r[key]) <= 0.001:
                return False
    return True


def _late_landing(field, prev, a, b, timing, protected):
    """The mixed decoder anticipates the pitch while the previous vowel continues."""
    j = round(4 * a['start'])
    pitches = [a['midi'], b['midi']]
    return (not prev.get('vocalDelivery') and not any(v['id'] in protected for v in (prev, a, b))
            and prev['midi'] == a['midi'] != b['midi'] and _end(prev) == a['start']
            and a['duration'] == .25 and a['start'] * 4 == j and j + 1 < len(field.t)
            and abs(timing[prev['id']]['sourceEndSeconds'] - timing[a['id']]['sourceStartSeconds']) <= .04
            and max(field.activity[:2, j]) < 7
            and abs(field.raw[0, j] - b['midi']) < .6
            and np.max(abs(field.raw[1, j:j + 2] - pitches)) < .6
            and np.max(abs(field.core[:2, j:j + 2] - pitches)) < .6)


def _sung_pickup(field, a, b, after):
    """A neighbour and its return can start within one decoder event."""
    j = round(4*a['start'])
    if (a['duration'] != .25 or a['start']*4 != j or j < 0 or j+1 >= len(field.t)
            or abs(a['midi']-b['midi']) < 2 or min(field.activity[:2, j]) < 10
            or after.get('vocalDelivery') or _end(b) != after['start'] or after['midi'] != a['midi']):
        return False
    # A new attack and two plateaus must be audible on *both* contours.
    # Do not keep the unstable start of a scoop or a carry from the last word.
    target = np.array([a['midi'], b['midi']])[:, None]
    return np.min(np.mean(abs(field.voiced[:2, j:j+2]-target) < .65, axis=2)) >= .7


def _landing(notes, timing, moves, field=None, *, steady=False, protected=()):
    """Use the landing for a two-plateau pickup within one decoded vowel.

    Only freshly inferred turns have the same decoder provenance at both
    ends. Two separately articulated notes or a longer run keep the slur.
    """
    result = []
    for i, b in enumerate(notes):
        if not result or result[-1].get('slurTo') != b['id']:
            result.append(b)
            continue
        a = result[-1]
        x, y = timing[a['id']], timing[b['id']]
        returns = (
            field is not None and not steady
            and len(result) > 1
            and b['duration'] >= 0.5
            and result[-2]['midi'] == b['midi']
            and _end(result[-2]) == a['start']
            and a['duration'] <= 0.375
            and max(field.activity[:2, round(4 * b['start'])]) < 6
        )
        if (
            b['id'] != a['id'] + '-turn'
            or not x['sourceIds']
            or x['sourceIds'] != y['sourceIds']
            or _end(a) != b['start']
            or abs(x['sourceEndSeconds'] - y['sourceStartSeconds']) > 0.001
            or abs(a['midi'] - b['midi']) > 3
            or (not returns and a['duration'] > 0.25)
            or y['sourceEndSeconds'] - y['sourceStartSeconds'] < 0.21
            or x['sourceEndSeconds'] - x['sourceStartSeconds'] > (0.26 if returns else 0.23)
            # A rapidly scooped consonant is still a single written note.
            # Use seconds as well as the grid so a short, fast cell doesn't
            # qualify just because the singer filled that entire cell.
            or (steady and field is not None and i+1 < len(notes) and len(x['sourceIds']) == 1
                and x['sourceEndSeconds']-x['sourceStartSeconds'] >= .15
                and (len(result) == 1 or _end(result[-2]) < a['start'])
                and _sung_pickup(field, a, b, notes[i+1]))
            or i + 1 < len(notes)
            and b['duration'] <= 0.25
            and _end(b) == notes[i + 1]['start']
            and not (
                field is not None and not steady
                and len(result) > 1
                and result[-2]['midi'] == a['midi']
                and b['midi'] == notes[i + 1]['midi']
                and max(field.activity[:2, round(4 * b['start'])]) < 7
            )
            and notes[i + 1]['duration'] <= 0.25
            and len(x['sourceIds']) > 1
        ):
            result.append(b)
            continue
        n = dict(a, midi=b['midi'], duration=_end(b) - a['start'])
        del n['slurTo']
        if steady and len(result) > 1 and _late_landing(field, result[-2], a, b, timing, protected):
            prev = result[-2]
            old = timing[prev['id']]
            result[-2] = dict(prev, duration=b['start'] - prev['start'])
            result[-1] = dict(n, start=b['start'], duration=b['duration'])
            timing[prev['id']] = dict(old, scoreEndSeconds=y['scoreStartSeconds'],
                                      sourceEndSeconds=y['sourceStartSeconds'])
            timing[a['id']] = dict(y, noteId=a['id'])
            moves.append(dict(kind='landing-time', notes=[prev, a, b], times=[old, x, y],
                              after=result[-1], previous=result[-2]))
            continue
        timing[a['id']] = dict(x, sourceEndSeconds=y['sourceEndSeconds'], scoreEndSeconds=y['scoreEndSeconds'])
        moves.append(dict(kind='landing', notes=[a, b], times=[x, y], after=n))
        result[-1] = n
    return result


def _closing_vowel(field, i, midi, before, current):
    """Distinguish a closing diphthong from a second sung attack.

    A vowel can change colour dramatically near the end of a phrase.
    Require progressive loss of upper harmonics relative to its own
    fundamental on both tracks, through an uninterrupted, stable pitch.
    A consonant at either the decoded time or the score time vetoes it.
    """
    if (not hasattr(field, 'vowel') or not hasattr(field, 'transients')
            or i < 1 or i+1 >= len(field.t) or field.step < .08
            or not 45 <= midi <= 81 or current['sourceStartSeconds']-before['sourceEndSeconds'] > .01
            or current['sourceStartSeconds']-before['sourceStartSeconds'] < .18
            or current['sourceEndSeconds']-current['sourceStartSeconds'] < 1.5*field.step):
        return False
    boundary = current['sourceStartSeconds']
    if abs(boundary-field.t[i]) > .1:
        return False
    a = round((min(boundary, field.t[i])-.055)*vocal_grid.FPS)
    b = round((max(boundary, field.t[i])+.055)*vocal_grid.FPS)+1
    if (a < 0 or any(b > len(row) or not np.all(row[a:b] < 6) for row in field.transients[:2])
            or not np.all(field.curve[:2, i, 1] < 3.5)
            or not np.all(abs(field.voiced[:2, i-1:i+1]-midi) < .55)
            or not np.all(abs(field.core[:2, i+1]-midi) < .55)):
        return False
    centres = vocal_grid.BAND_EDGES[1:-1]
    profile = field.vowel[:2, i-1:i+2]
    if profile.shape != (2, 3, len(centres)):
        return False
    hz = 440*2**((midi-69)/12)

    def band(f):
        return profile[:, :, abs(centres-f) < .16*f+30].max(axis=2)

    upper = np.maximum.reduce([band(hz*k) for k in range(2, 6)])
    ratio = (10/math.log(10)) * (upper - band(hz))
    return bool(np.all(np.diff(ratio, axis=1) < -3) and np.all(ratio[:, -1] < -6))


def _close_tails(field, notes, timing, locked, moves):
    """Check once ordinary coalescing has revealed the actual phrase end."""
    out = []
    for j, n in enumerate(notes):
        prev = out[-1] if out else None
        if (not prev or prev['midi'] != n['midi'] or _end(prev) != n['start']
                or prev['id'] in locked or n['id'] in locked or min(prev['duration'], n['duration']) < .5
                or j+1 == len(notes) or notes[j+1]['start']-_end(n) < .5
                or n['start']*4 % 1 or _repeated_pulse(out, n)):
            out.append(n)
            continue
        x, y = timing[prev['id']], timing[n['id']]
        if not _closing_vowel(field, int(n['start']*4), n['midi'], x, y):
            out.append(n)
            continue
        tail = dict(prev, duration=_end(n)-prev['start'])
        moves.append(dict(kind='held', notes=[prev, n], times=[x, y], after=tail))
        out[-1] = tail
        timing[prev['id']] = dict(x, sourceEndSeconds=y['sourceEndSeconds'],
                                  scoreEndSeconds=y['scoreEndSeconds'],
                                  sourceIds=list(dict.fromkeys(x['sourceIds']+y['sourceIds'])))
    return out


def _repeated_pulse(out, n):
    return len(out) >= 3 and all(
        h['midi'] == n['midi'] and h['duration'] == .5 and _end(h) == n['start'] - r*.5
        for r, h in enumerate(reversed(out[-3:]))
    )


def _quick_diction(field):
    """Keep quiet consonants in runs of distinctly decoded sixteenths.

    Count adjacent attacks, not pitch samples from a sustained vowel.
    Require three unisons in succession in both decodes and at least
    four attacks across one beat, allowing one weak syllable to drop out.
    """
    raw = field.raw[:2]
    if raw.shape[1] < 5:
        return np.zeros(raw.shape[1], dtype=bool)
    sounded = (raw > 0) & (abs(raw - field.core[:2]) < .8)
    both = sounded.all(axis=0) & (abs(raw[0] - raw[1]) < .6)
    repeated = both[1:] & both[:-1] & (abs(np.diff(raw[0])) < .6)
    dense = np.convolve(sounded.any(axis=0).astype(int), np.ones(5), 'same') >= 4
    triplet = np.r_[False, repeated[:-1] & repeated[1:], False]
    centres = dense & (np.convolve(triplet, np.ones(3), 'same') > 0)
    return (np.convolve(centres, np.ones(5), 'same') > 0) & sounded.any(axis=0)


def _connected_scoops(field, notes, timing, protected, diction, moves):
    """One decoder anticipates the landing, the other splits off a pickup.

    Only collapse the tail of a repeated pitch into the new syllable.
    Keep an audible second attack, a breath and any independent slur.
    """
    out, landed = [], set()
    for b in notes:
        if len(out) < 2:
            out.append(b)
            continue
        prev, a = out[-2:]
        i = round(4 * a['start'])
        j = i + 1
        x, y = timing[a['id']], timing[b['id']]
        turn = (a.get('slurTo') == b['id'] == a['id'] + '-turn'
                and x['sourceIds'] == y['sourceIds'])
        if (
            a['start'] * 4 != i or j >= len(field.t) or diction[i]
            or a['duration'] != .25 or b['duration'] > .5
            or _end(prev) != a['start'] or _end(a) != b['start']
            or prev['midi'] != a['midi'] or not 1 <= abs(a['midi'] - b['midi']) <= 3
            or a['id'] in protected or b['id'] in protected
            or a['id'] in landed
            or (prev['duration'] == .25 and len(out) >= 3
                and out[-3]['midi'] == a['midi'] and out[-3]['duration'] == .25
                and _end(out[-3]) == prev['start'])
            or any(n.get('vocalDelivery') for n in (prev, a, b))
            or prev.get('slurTo') or b.get('slurTo') or (a.get('slurTo') and not turn)
            or abs(x['sourceEndSeconds'] - y['sourceStartSeconds']) > .03
            or not x['sourceIds'] or not y['sourceIds']
            or min(abs(field.raw[:2, i] - b['midi'])) > .55
            or max(abs(field.core[:2, j] - b['midi'])) > .6
            or np.all(field.raw[:2, j] > 0)
            or (b['duration'] >= .5 and min(field.activity[:2, i]) >= 7
                and np.any(field.raw[:2, j] > 0))
            or max(field.activity[:2, j]) >= 7
            or min(field.curve[:2, j, 1]) >= 4
        ):
            out.append(b)
            continue
        n = dict(a, midi=b['midi'], duration=_end(b) - a['start'])
        n.pop('slurTo', None)
        timing[a['id']] = dict(
            x, sourceEndSeconds=y['sourceEndSeconds'], scoreEndSeconds=y['scoreEndSeconds'],
            sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
        )
        moves.append(dict(kind='scoop', notes=[a, b], times=[x, y], after=n))
        out[-1] = n
        landed.add(n['id'])
    return out, landed


def _tail_before_change(field, i, prev, n, after):
    """The decoder can retrigger on a release or a slide into the next beat."""
    if (n['duration'] != .25 or prev['duration'] not in (.25, .5)
            or n['start'] * 4 != i or i % 2 == 0 or i + 1 >= len(field.t)
            or not 1 <= abs(n['midi'] - after['midi']) <= 5
            or min(field.activity[:2, i]) < 7):
        return False
    tail = field.voiced[:2, i, -7:]
    landing = field.voiced[:2, i + 1, :4]
    step = after['midi']
    slide = (max(field.activity[:2, i + 1]) < 7
             and np.all(abs(tail[:, -1] - step) < .6)
             and np.all(abs(landing - step) < .6)
             and np.all(abs(tail[:, 0] - n['midi']) < .65))
    released = (min((tail == 0).sum(axis=1)) >= 3 and max(field.curve[:2, i, 1]) < 2
                and min(field.activity[:2, i + 1]) >= 12)
    return slide or released


def _one_vowel(field, first, second):
    """Very short unisons can share a grid cell and its one loud attack.

    Check the second decoder time, including the adjacent cells. A real
    release or a second consonant in either foreground protects the word.
    """
    attack = second['sourceStartSeconds']
    return attack - first['sourceEndSeconds'] <= 0.025 and _quiet_seam(field, attack)


def _quiet_seam(field, attack):
    if hasattr(field, 'transients'):
        a = max(0, round((attack - 0.04) * vocal_grid.FPS))
        b = round((attack + 0.04) * vocal_grid.FPS) + 1
        return all(b <= len(track) and np.max(track[a:b]) < 7 for track in field.transients[:2])
    i = int(np.searchsorted(field.t, attack))
    nearby = slice(max(0, i - 2), i + 2)
    dt = abs(field.peak[:2, nearby] - attack)
    if not dt.size or not np.all(np.isfinite(dt)):
        return False
    return not np.any((dt <= 0.04) & (field.activity[:2, nearby] >= 7))


def _unvoiced_release(field, line, timing, locked, moves):
    """Reject a short staircase heard as one fading vowel on the lead.

    Require matching decoder boundaries and a voiced first pitch on both
    contours, but no sustained pitch in the last fragment on either one.
    """
    if not hasattr(field, 'events') or not hasattr(field, 'transients'):
        return line
    events = field.events[vocal_grid.LEAD]
    out = []
    for n in line:
        out.append(n)
        if len(out) < 3 or n['duration'] > 0.25:
            continue
        a, b, c = out[-3:]
        if (
            max(a['duration'], b['duration']) > 0.25
            or _end(c) - a['start'] > 0.5
            or _end(a) != b['start']
            or _end(b) != c['start']
            or any(x['id'] in locked for x in (a, b, c))
            or not 0 < abs(a['midi'] - b['midi']) <= 2
            or b['midi'] - a['midi'] != c['midi'] - b['midi']
        ):
            continue
        x, y, z = (timing[t['id']] for t in (a, b, c))
        if not _one_vowel(field, x, y) or not _one_vowel(field, y, z):
            continue
        if not any(
            abs(e['start'] - x['sourceStartSeconds']) < 0.04
            and abs(e['end'] - z['sourceEndSeconds']) < 0.04
            and abs(e['midiFloat'] - a['midi']) < 0.55
            for e in events
        ):
            continue
        j = round(a['start'] * 4)
        k = round(c['start'] * 4)
        if (
            k <= j
            or min((abs(field.voiced[:2, j] - a['midi']) < 0.7).sum(axis=1)) < 4
            or max((field.voiced[:2, k] > 0).sum(axis=1)) > 3
        ):
            continue
        joined = dict(a, duration=_end(c) - a['start'])
        ids = list(dict.fromkeys(x['sourceIds'] + y['sourceIds'] + z['sourceIds']))
        timing[a['id']] = dict(
            x, sourceIds=ids, sourceEndSeconds=z['sourceEndSeconds'], scoreEndSeconds=z['scoreEndSeconds']
        )
        moves.append(dict(kind='unvoiced-release', notes=[a, b, c], times=[x, y, z], after=joined))
        out[-3:] = [joined]
    return out


def _turns(field, notes, clock, moves):
    """Two fast pitch centres in a single decoded vowel take a slur."""
    if not hasattr(field, 'transients') or not hasattr(field, 'events'):
        return
    linked = _linked(notes)
    for i, (a, b) in enumerate(zip(notes, notes[1:])):
        if (
            _end(a) != b['start']
            or min(a['duration'], b['duration']) >= 0.25
            or max(a['duration'], b['duration']) > 0.25
            or not 0 < abs(a['midi'] - b['midi']) <= 3
            or any(n['id'] in linked or n.get('vocalDelivery') for n in (a, b))
        ):
            continue
        x, y = clock[i : i + 2]
        s, e = x['sourceStartSeconds'], y['sourceEndSeconds']
        if not _one_vowel(field, x, y) or not any(
            abs(v['start'] - s) < 0.04
            and e - 0.04 < v['end'] < e + 0.1
            and min(abs(v['midiFloat'] - n['midi']) for n in (a, b)) < 0.6
            for stream in field.events[:2]
            for v in stream
        ):
            continue
        first, last = math.floor(a['start'] * 4), math.ceil(_end(b) * 4)
        cells = field.voiced[:2, first:last]
        if any(max((abs(cells - n['midi']) < 0.65).sum(axis=(1, 2))) < 4 for n in (a, b)):
            continue
        notes[i] = dict(a, slurTo=b['id'])
        linked.add(b['id'])
        moves.append(dict(kind='short-turn', notes=[a, b], times=[x, y], after=notes[i]))


def _phrase(field, notes, timing, common, locked, moves):
    # The regular subdivision may be displaced by a sixteenth for a whole
    # passage. Use nearby substantial notes as witnesses to its phase.
    def accent(seq, at):
        weights = [0.0, 0.0]
        for n in seq:
            distance = abs(n['start'] - at)
            if distance > 6 or n['duration'] < 0.375 or n.get('vocalDelivery'):
                continue
            weights[round(n['start'] * 4) % 2] += (7 - distance) * min(n['duration'], 1)
        if max(weights) >= 3 and max(weights) >= 2 * min(weights):
            return int(weights[1] > weights[0])

    def resolve(n):
        m = n['midi']
        j = round(n['start'] * 4)
        votes = field.core[:2, j]
        target = round(votes.mean())
        if (
            m % 12 not in common
            and n['duration'] < 0.55
            and abs(votes[0] - votes[1]) < 0.4
            and abs(target - m) == 1
            and target % 12 in common
        ):
            return int(target)
        return m

    out, clock = [], []
    for i, n in enumerate(notes):
        r = timing[n['id']]
        left = out[-1] if out else None
        right = notes[i + 1] if i + 1 < len(notes) else None
        if n['id'] in locked:
            out.append(n)
            clock.append(r)
            continue
        t = n['start']
        seq = notes[max(0, i - 16) : i + 17]
        phase = accent(seq, t)
        pitch = resolve(n)
        a, shape = _level(field, n)
        target = None
        if (
            left
            and left['id'] not in locked
            and _end(left) == t
            and r['sourceStartSeconds'] - clock[-1]['sourceEndSeconds'] <= 0.065
        ):
            brief = min(left['duration'], n['duration'])
            same = left['midi'] == pitch
            aligned = phase is not None and (4 * t - phase) % 2 == 0
            pickup = phase is not None and (4 * left['start'] - phase) % 2 == 0
            # Repeated consonants in sixteenth-note runs can be much
            # softer than the first. Keep their counted subdivisions.
            dense = sum(z['duration'] <= 0.375 and abs(z['start'] - t) < 2.5 for z in seq) >= 5
            fast = dense or sum(z['duration'] <= 0.25 and abs(z['start'] - t) <= 1 for z in seq) >= 4
            if same and brief < 0.25 and pitch == n['midi']:
                if _one_vowel(field, clock[-1], r):
                    target = pitch
            elif same and (not fast or brief < 0.25 or shape < 4.5) and (t % 1 or brief < 0.25):
                if a < 7 and shape < 4.5 or brief <= 0.375 and a < 10 and shape < 10 and not aligned:
                    target = pitch
                if brief <= 0.25 and shape < 9 and a < 7 and (n['duration'] >= 0.5 or brief < 0.25):
                    target = pitch
            elif not fast and 0 < abs(left['midi'] - pitch) <= 2 and not aligned:
                if (
                    left['duration'] <= 0.25
                    and n['duration'] >= 0.25
                    and pickup
                    and a < 7
                    and shape < 12
                    and pitch > left['midi']
                ):
                    # If the following note is another articulation at
                    # this pitch the first vowel is an approach, not a tail.
                    target = pitch
                elif (
                    n['duration'] <= 0.375
                    and a < 5
                    and shape < 9
                    and (left['duration'] > 0.375 or pitch % 12 not in common)
                    and (t % 1 > 0.25 or right and right['midi'] == pitch)
                ):
                    target = left['midi']
                elif left['duration'] <= 0.25 and n['duration'] > 0.5 and a < 3 and shape < 7:
                    target = left['midi']
            if (
                not same
                and n['duration'] <= 0.375
                and pitch % 12 not in common
                and a < 4
                and shape < 8
                and abs(left['midi'] - pitch) <= 1
            ):
                target = left['midi']
            # At slow tempi, a new consonant can fall past the short
            # grid neighbourhood. The two actual decoder attacks still
            # agree. Preserve these repeats inside a running subdivision.
            if (
                same
                and field.step >= 0.18
                and n['duration'] >= 0.25
                and left['duration'] >= 0.25
                and t * 4 % 1 == 0
                and np.all(abs(field.raw[:2, round(4 * t)] - pitch) < 0.65)
                and (
                    fast
                    and shape >= 3
                    and left['duration'] == n['duration'] == 0.25
                    or a > 7
                    and r['sourceStartSeconds'] - field.t[round(t * 4)] > 0.08
                )
            ):
                target = None
            if (
                right
                and right['id'] not in locked
                and pitch == n['midi'] == right['midi']
                and 0 < left['midi'] - pitch <= 2
                and run_eighth(seq, left, n, right)
            ):
                target = left['midi']
            # In a legato line a pickup can be decoded twice just as
            # easily as within one event. Require both pitch tracks to
            # reach the higher centre, with no new attack at the landing.
            if 0 < pitch - left['midi'] <= 2 and left['duration'] <= 0.25 and pitch == n['midi']:
                a0 = left['start']
                j = round(4 * t)
                body = field.voiced[:2, j]
                stable = (abs(body - pitch) < 0.7).sum(axis=1).min() >= 6
                climb = (
                    right
                    and right['start'] == _end(n)
                    and right['duration'] <= 0.375
                    and 0 < right['midi'] - pitch <= 3
                    and n['duration'] <= 0.25
                )
                climb = climb or (
                    len(out) > 1
                    and _end(out[-2]) == a0
                    and out[-2]['duration'] <= 0.25
                    and 0 < left['midi'] - out[-2]['midi'] <= 3
                )
                text = (
                    right
                    and right['start'] == _end(n)
                    and right['midi'] == pitch
                    and left['duration'] == n['duration'] == 0.25
                    and (fast or right['duration'] <= 0.5)
                )
                lag = r['sourceStartSeconds'] - clock[-1]['sourceStartSeconds']
                same_attack = (
                    t * 4 % 1
                    and lag <= 0.18
                    and n['duration'] >= 0.25
                    and abs(field.raw[1, round(4 * a0)] - pitch) < 0.6
                )
                paired = (
                    not a0 % 0.5
                    and n['duration'] >= 0.25
                    and a < 10
                    and (not fast or lag < 0.19 or abs(field.raw[1, round(a0 * 4)] - pitch) < 0.6)
                    and (left['duration'] + n['duration'] <= 0.625 or lag < 0.21 or not dense)
                )
                if (stable or same_attack) and (same_attack or paired) and not climb and not text:
                    target = pitch
                # A change in a pair of repeated vowels often straddles
                # the cell edge. Preserve the two measured attacks on
                # the pulse and spell the short approach at its landing.
                if (
                    len(out) > 1
                    and not a0 % 0.5
                    and j > 0
                    and max(field.activity[:2, j]) < 7
                    and stable
                    and not climb
                    and _end(out[-2]) == a0
                    and (
                        (
                            out[-2]['midi'] == left['midi']
                            and right
                            and _end(n) == right['start']
                            and right['midi'] == pitch
                            and left['duration'] == n['duration'] == 0.25
                        )
                        or (out[-2]['midi'] == pitch and n['duration'] >= 0.5 and lag < 0.26)
                    )
                ):
                    target = pitch
                if (
                    t * 4 % 1 == 0
                    and left['duration'] == n['duration'] == 0.25
                    and a >= 7
                    and shape >= 12
                    and min(field.curve[:2, j, 1]) >= 2
                    and max(abs(field.core[:2, j - 1] - left['midi'])) < 0.6
                    and max(abs(field.core[:2, j] - pitch)) < 0.6
                ):
                    target = None
        if target is not None:
            x = clock[-1]
            ids = list(dict.fromkeys(x['sourceIds'] + r['sourceIds']))
            last = dict(left, midi=target, duration=_end(n) - left['start'])
            moves.append(dict(kind='continuous', notes=[left, n], times=[x, r], after=last))
            clock[-1] = dict(
                x, sourceEndSeconds=r['sourceEndSeconds'], scoreEndSeconds=r['scoreEndSeconds'], sourceIds=ids
            )
            out[-1] = last
            continue
        item = dict(n, midi=pitch)
        if pitch != n['midi']:
            moves.append(dict(kind='center', notes=[n], times=[r], after=item))
        out.append(item)
        clock.append(r)
    # A note played behind an established pulse can sit halfway between
    # two grid points. Look at the subdivisions on *both* sides, preserving
    # late sixteenths in a run and the original syllable on the audio clock.
    for i, n in enumerate(out):
        t = n['start']
        if (
            n['id'] in locked
            or n['duration'] < 0.5
            or not t % 0.5
            or t % 0.5 > 0.25
            or i
            and out[i - 1]['id'] in locked
        ):
            continue
        near = [x for x in out[max(0, i - 12) : i + 13] if abs(x['start'] - t) <= 5 and x != n]
        if len(near) < 5 or sum(x['start'] % 0.5 == 0 for x in near) < 0.7 * len(near):
            continue
        at = t - t % 0.5
        if i and (at - out[i - 1]['start'] < 0.5 or out[i - 1]['start'] % 0.5 and _end(out[i - 1]) > at):
            continue
        if i + 1 < len(out) and out[i + 1]['start'] % 0.5 and out[i + 1]['start'] < t + 1:
            continue
        landing = round(t * 4)
        if not (abs(field.core[:2, landing] - n['midi']) < 1.0).all():
            continue
        edge = float(field.t[0] + at * 4 * field.step)
        lag = clock[i]['sourceStartSeconds'] - edge
        together = (
            i >= 2
            and _end(out[i - 1]) == t
            and _end(out[i - 2]) == out[i - 1]['start']
            and all(
                z['sourceStartSeconds'] - z['scoreStartSeconds'] >= 0.15 * field.step for z in clock[i - 2 : i]
            )
        )
        if lag >= field.step - 1e-6 and not (together and lag <= 1.25 * field.step):
            continue
        item = dict(n, start=at, duration=_end(n) - at)
        moves.append(dict(kind='meter', notes=[n], times=[clock[i]], after=item))
        out[i] = item
        clock[i] = dict(clock[i], scoreStartSeconds=edge)
        if i and _end(out[i - 1]) > at:
            out[i - 1] = dict(out[i - 1], duration=at - out[i - 1]['start'])
            clock[i - 1] = dict(clock[i - 1], scoreEndSeconds=edge)
    return out, clock


def run_eighth(seq, left, n, right):
    """A short anticipation between two clearly metered eighths."""
    if not right or _end(n) != right['start'] or right['start'] % 0.5 or right['duration'] < 0.375:
        return False
    if n['duration'] > 0.25 or not 0.375 <= right['start'] - left['start'] <= 0.5:
        return False
    return (
        sum(z['duration'] >= 0.375 and z['start'] % 0.5 == 0 for z in seq if abs(z['start'] - n['start']) < 3)
        >= 4
    )


def _pickup(field, i, note, row):
    """Two decoded syllables quantised as one. Restore their actual IDs."""
    if note['duration'] not in (0.5, 0.75) or len(row['sourceIds']) != 2 or i + 1 >= len(field.t):
        return
    pair = slice(i, i + 2)
    raw = field.raw[:2, pair]
    pitches = np.rint(raw.mean(axis=0)).astype(int)
    soft_step = (note['duration'] == .75 and min(field.novel[:2, i + 1]) >= 10
                 and max(abs(field.core[:2, i] - pitches[0])) < .5)
    if (
        min(pitches) < 36
        or max(pitches) > 88
        or note['midi'] not in pitches
        or not 1 <= abs(pitches[0] - pitches[1]) <= 4
        or abs(raw - pitches).max() > 0.45
        or min(field.activity[:2, i + 1]) < (5 if soft_step else 7)
        or min(field.novel[:2, i + 1]) < 6
        or min(field.activity[:2, i]) < 5
    ):
        return
    for source, indices in zip(('game', 'lead'), field.rawix[:2, pair]):
        if row['sourceIds'] == [f'{source}-{j}' for j in indices]:
            break
    else:
        return
    support = abs(field.voiced[:2, pair] - pitches[:, None]) < 0.65
    frames = support.sum(axis=-1)
    if frames.min() < 4 or frames.max(axis=0).min() < 7:
        return
    return tuple(map(int, pitches))


def _sung_step(field, i, left, note, right):
    """A stable pickup and a new vowel can share a single decoder event.

    Look for a semitone after a breath or the middle of a stepwise
    ascent/descent into a repeated note. Both contours must settle.
    """
    j = i + 1
    m = note['midi']
    if (j >= len(field.t) or _end(note) != right['start']
            or left.get('vocalDelivery') or right.get('vocalDelivery')
            or min(field.activity[:2, j]) < 5 or min(field.novel[:2, j]) < 8):
        return
    first = round(field.core[:2, i].mean())
    breath = (_end(left) + .75 <= note['start'] and abs(m - first) == 1
              and abs(right['midi'] - m) in (1, 2) and note['duration'] <= 1)
    stairs = (left['duration'] == .25 and _end(left) == note['start']
              and note['duration'] == .75 and right['midi'] == m
              and 1 <= abs(m - first) <= 2 and 0 < (first - left['midi']) * (m - first) <= 4)
    if not (breath or stairs) or min(abs(field.raw[:2, i] - m)) > .55:
        return
    pitches = np.array([first, m])
    frames = (abs(field.voiced[:2, i:j + 1] - pitches[:, None]) < .6).sum(axis=-1)
    if (np.max(abs(field.core[:2, i:j + 1] - pitches)) <= .45
            and frames[:, 0].min() >= 9 and frames[:, 1].min() >= (14 if breath else 8)):
        return int(first), m


def _continuous_approach(field, j, previous, pitch, onset):
    """One vowel can arrive at pitch just as its spectrum changes.

    Require a continuous approach over the last 80 ms and a steady arrival
    in both contours. A decoder onset or consonant in either view wins.
    """
    if (
        field.voiced.shape[2] < 8
        or np.any(field.rawix[:2, j] >= 0)
        or not _quiet_seam(field, onset)
    ):
        return False
    direction = 1 if pitch > previous else -1
    glide = direction * (field.voiced[:2, j - 1, -8:] - pitch)
    steps = np.diff(glide, axis=1)
    return bool(
        np.all(glide[:, 0] <= -1)
        and np.all((steps >= -0.25) & (steps <= 1))
        and np.all(abs(glide[:, -2:]) < 0.65)
        and np.all(abs(field.voiced[:2, j, :5] - pitch) < 0.65)
    )


def _sounding_release(field, n, row, right):
    """Notation shortened the gate before the last vowel had finished.

    Only the part of the original decoder gate that both tracks still
    voice can become a release. Never extend the source clock into a gap.
    """
    j = round(_end(n) * 4)
    if (j != _end(n) * 4 or j + 1 >= len(field.t) or right.get('vocalDelivery')
            or right['start'] - _end(n) < .5 or n['duration'] < .5
            or row['sourceEndSeconds'] < field.t[j] + field.step
            or min(field.novel[:2, j]) < 8 or min(field.activity[:2, j]) < 3):
        return
    centres = field.core[:2, j]
    pitch = int(round(centres.mean()))
    attack = float(field.peak[:2, j].mean())
    if (not 1 <= abs(pitch - n['midi']) <= 4 or pitch == right['midi']
            or max(abs(centres - pitch)) > .5 or np.ptp(field.peak[:2, j]) > .035
            or (abs(field.voiced[:2, j] - pitch) < .65).sum(axis=1).min() < 9
            or not row['sourceStartSeconds'] + .08 < attack < row['sourceEndSeconds'] - .08):
        return
    last = j + 1
    if (j + 2 < len(field.t) and row['sourceEndSeconds'] >= field.t[j] + 1.75 * field.step
            and max(abs(field.core[:2, j + 1] - pitch)) <= .5):
        last += 1
    tail = dict(n, id=n['id'] + '-release', start=j / 4, duration=(last - j) / 4, midi=pitch)
    return tail, attack, float(field.t[last])


def _inside(field, notes, clock, locked, moves, *, steady=False, diction=None):
    """Recover a second vowel *within* an existing carrier, never in a rest.

    In a repeated run a consonant can change the spectrum long before
    there is any dip in volume. Outside a run require a different stable
    pitch plus the local attack on both the mix and the foreground track.
    """
    out, times = [], []
    for i, (n, row) in enumerate(zip(notes, clock, strict=True)):
        out.append(n)
        times.append(row)
        if (
            i == 0
            or i + 1 == len(notes)
            or n['id'] in locked
            or n['duration'] < 0.5
            or n['start'] * 4 % 1
            or row.get('onsetEvidence') == 'spectral'
        ):
            continue
        left, right = notes[i - 1], notes[i + 1]
        release = _sounding_release(field, n, row, right) if steady else None
        if release:
            tail, attack, end = release
            out.append(tail)
            times[-1] = dict(row, sourceEndSeconds=attack, releaseEvidence='next-attack')
            times.append(dict(row, noteId=tail['id'], sourceStartSeconds=attack, onsetEvidence='spectral',
                              scoreStartSeconds=row['scoreEndSeconds'], scoreEndSeconds=end))
            moves.append(dict(kind='sounding-release', notes=[n], times=[row], after=tail))
            continue
        m = n['midi']
        start = int(n['start'] * 4)
        pickup = _pickup(field, start, n, row) if steady else None
        if steady and not pickup and len(row['sourceIds']) == 1:
            pickup = _sung_step(field, start, left, n, right)
        for j in range(start + 1, math.floor(_end(n) * 4)):
            centres = field.core[:2, j]
            pitch = round(centres.mean())
            if not 36 <= pitch <= 88 or np.max(abs(centres - pitch)) > 0.45:
                continue
            attack = min(field.activity[:2, j])
            shape = min(field.novel[:2, j])
            support = (abs(field.voiced[:2, j] - pitch) < 0.65).sum(axis=1).min()
            onset = float(field.peak[0, j])
            if (
                abs(onset - field.peak[1, j]) > 0.035
                or not row['sourceStartSeconds'] + 0.075 < onset < row['sourceEndSeconds'] - 0.075
            ):
                continue
            split = pickup and j == start + 1 and pitch == pickup[1]
            # A quiet repeated consonant between consecutive sixteenths.
            # Require a local change of vowel on BOTH contours even when
            # the preceding run is clear. Never subdivide an entire hold.
            pulse = (diction is not None and diction[start] and pitch == m == left['midi']
                     and left['duration'] == right['duration'] == .25 and n['duration'] == .5
                     and _end(left) == n['start'] and _end(n) == right['start']
                     and 1 <= abs(right['midi'] - m) <= 3 and support >= 8 and shape >= 3)
            if not split and not pulse and m == pitch:
                if (
                    n['duration'] != 0.5
                    or left['duration'] != 0.25
                    or _end(left) != n['start']
                    or _end(n) != right['start']
                    or m != right['midi']
                    or shape < 5.5
                    or support < (4 if attack >= 12 and shape >= 9 else 7)
                    or i < 2
                    or _end(notes[i - 2]) != left['start']
                    or notes[i - 2]['duration'] > 0.375
                ):
                    continue
                repeated = left['midi'] == m and right['duration'] == 0.5
                moving = left['midi'] != m and right['duration'] == 0.25 and shape >= 10 and attack >= 5
                if moving and _continuous_approach(field, j, left['midi'], pitch, onset):
                    continue
                if not (repeated or moving):
                    continue
            elif not split and not pulse and (
                steady
                or abs((pitch - m + 6) % 12 - 6) < 3
                or abs(pitch - m) > 10
                or attack < 7
                or shape < 5
                or j % 2
                or n['duration'] < 1
                or j - start < 2
                or support < 8
            ):
                continue
            beat = j / 4
            first = dict(n, duration=beat - n['start'], midi=pickup[0] if split else m)
            tail = dict(n, id=n['id'] + '-attack', start=beat, duration=_end(n) - beat, midi=pitch)
            edge = float(field.t[j])
            out[-1:] = [first, tail]
            times[-1:] = [
                dict(row, scoreEndSeconds=edge, sourceEndSeconds=onset, releaseEvidence='next-attack'),
                dict(
                    row,
                    noteId=tail['id'],
                    scoreStartSeconds=edge,
                    sourceStartSeconds=onset,
                    onsetEvidence='spectral',
                ),
            ]
            moves.append(
                dict(
                    kind='interior',
                    notes=[n],
                    times=[row],
                    after=tail,
                    centres=centres.round(2).tolist(),
                    change=round(float(shape), 2),
                )
            )
            if split:
                if len(row['sourceIds']) == 2:
                    times[-2]['sourceIds'] = row['sourceIds'][:1]
                    times[-1]['sourceIds'] = row['sourceIds'][1:]
                moves[-1].update(kind='pickup', first=first)
            break
    return out, times


def _held_return(field, line, isolated, moves):
    """A long answer that starts in just the foreground decoder.

    A chorus double often outlasts the central singer. Require the same
    local attack in the two separated tracks, a sustained vowel on the
    mixed contour and a previous statement with the same approach.
    """
    if not isolated or not _plain_take(field, *isolated):
        return line
    linked = _linked(isolated[0])
    candidates = _rows(isolated)
    for a, b, c in zip(candidates, candidates[1:], candidates[2:]):
        n = c['note']
        if (
            n['duration'] < 1.5
            or n['id'] in linked
            or n.get('vocalDelivery')
            or a['midi'] == b['midi']
            or b['midi'] == c['midi']
            or a['stop'] != b['note']['start']
            or b['stop'] != n['start']
            or n['start'] * 4 % 1
        ):
            continue
        i = int(n['start'] * 4)
        j = i + round(n['duration'] * 4)
        if (
            j > len(field.t)
            or max(abs(field.raw[1:, i] - c['midi'])) > 0.75
            or any(
                r['note']['id'] == n['id']
                or (r['stop'] > n['start'] and r['note']['start'] < c['stop'])
                or (r['end'] > c['start'] + 0.001 and r['start'] < c['end'] - 0.001)
                for r in line
            )
        ):
            continue
        if (abs((field.voiced[0, i:j] - c['midi'] + 6) % 12 - 6) < 0.65).mean() < 0.45:
            continue
        incoming = [r for r in line if r['stop'] == n['start'] and r['midi'] == b['midi']]
        if not incoming or not any(
            r['note']['start'] < n['start'] - 4
            and (r['note']['start'] - n['start']) % 4 == 0
            and r['midi'] == c['midi']
            and previous['midi'] == b['midi']
            and previous['stop'] == r['note']['start']
            and not r['note'].get('vocalDelivery')
            for previous, r in zip(line, line[1:])
        ):
            continue
        moves.append(dict(kind='sustained-return', notes=[], times=[c['clock']], after=n))
        line.append(c)
    return sorted(line, key=lambda r: r['start'])


def _arriving_pitch(field, before, n, after, scale):
    """Name a moving sixteenth by its target; don't erase its consonant."""
    if (
        n['duration'] != 0.25
        or n['start'] * 4 % 1
        or not after
        or after.get('vocalDelivery')
        or _end(n) != after['start']
        or _end(before[-1]) != n['start']
    ):
        return
    i = int(n['start'] * 4)
    m = n['midi']
    frames = field.voiced[:2, i]
    if (
        len(frames[0]) < 10
        or frames.min() <= 0
        or np.max(abs(frames[0] - frames[1])) > 0.6
        or np.max(abs(np.diff(frames, axis=1))) > 1.9
    ):
        return
    last = frames[:, -3:]
    target = after['midi']
    # In a train of repeated words a fresh consonant can briefly pull the
    # estimate below the reciting tone. Require the return inside the word.
    if (
        len(before) >= 3
        and 1 <= abs(m - target) <= 4
        and min(field.activity[:2, i]) >= 4
        and all(
            a['midi'] == target and not a.get('vocalDelivery') and _end(a) == b['start']
            for a, b in zip(before[-3:], [*before[-2:], n])
        )
        and np.max(abs(last.mean(axis=1) - target)) < 0.6
        and (abs(frames - m) < 0.6).sum(axis=1).max() <= 10
    ):
        return target
    # Between two different notes the average can fall on the one key
    # *not* held. Require the same direction and a stable destination.
    head, tail = (round(np.median(p)) for p in (frames[:, :4], last))
    step = tail - m
    if (
        abs(step) == 1
        and m - head == step
        and (target - tail) * step > 0
        and (head - before[-1]['midi']) * step >= 0
        and np.max(abs(last - tail)) < 0.6
        and np.max(abs(frames[:, :4] - head)) < 0.65
        and (abs(frames - m) < 0.55).sum(axis=1).max() < 5
    ):
        return tail
    if m % 12 not in scale:
        centre = np.median(frames[:, len(frames[0]) // 3 : 2 * len(frames[0]) // 3], axis=1)
        pitch = round(centre.mean())
        if (
            abs(m - pitch) == 1
            and pitch % 12 in scale
            and max(abs(centre - pitch)) < 0.48
            and (abs(frames - pitch) < 0.6).sum(axis=1).min() >= 5
            and (abs(frames - m) < 0.55).sum(axis=1).max() < 5
        ):
            return pitch


def _continuous(field, prev, n, x, y):
    """A curved approach has reached the target before the written attack."""
    delta = n['midi'] - prev['midi']
    if (
        prev['duration'] > 0.25
        or n['duration'] < 0.375
        or prev['start'] * 4 % 1
        or not 1 <= abs(delta) <= 5
        or x['sourceEndSeconds'] - x['sourceStartSeconds'] > 0.18
    ):
        return False
    i = int(prev['start'] * 4)
    j = i + 1
    if j >= len(field.t) or max(field.activity[:2, j]) >= 6 or max(field.curve[:2, j, 1]) > 2:
        return False
    if (abs(field.voiced[:2, j] - n['midi']) < 0.65).mean(axis=1).min() < 0.65:
        return False
    # There must be voiced evidence across the transition in both tracks.
    # In particular a short silence followed by a softer note is not a slide.
    path = (field.voiced[:2, i] - prev['midi']) * np.sign(delta)
    if (abs(path[:, :5]) < 0.65).sum(axis=1).min() < 2 or (abs(path[:, -5:] - abs(delta)) < 0.65).sum(
        axis=1
    ).min() < 3:
        return False
    return (
        np.min(np.diff(path, axis=1)) > -0.85
        and np.max(np.diff(path, axis=1)) < 1.9
        and (prev['duration'] == 0.25 or max(abs(field.peak[:2, i] - y['sourceStartSeconds'])) > 0.05)
    )


def _echo_turns(field, notes, clock, moves):
    """Keep two targets of a recurrent turn together under one syllable.

    In a choral answer the isolated lead may be singing another part. Use
    the mix and the answering stem, require the same approach and departure
    on a different statement, then locate each turn on its own clock.
    """
    linked = _linked(notes)
    groups = {}
    for j in range(1, len(notes) - 1):
        left, n, right = notes[j - 1 : j + 2]
        row = clock[j]
        if (
            n['duration'] != 0.5
            or n['start'] * 4 % 1
            or _end(left) != n['start']
            or _end(n) != right['start']
            or any(x.get('vocalDelivery') or x['id'] in linked for x in (left, n, right))
            or len(row['sourceIds']) != 1
            or row.get('onsetEvidence') == 'spectral'
        ):
            continue
        i = int(n['start'] * 4)
        if i + 1 >= len(field.t) or min(field.activity[[0, 2], i]) < 8:
            continue
        m = n['midi']
        # Several separated voices can track an octave apart. Compare
        # pitch classes, retain the register chosen by the foreground pass.
        body = field.voiced[[0, 2], i]
        targets = np.arange(m - 3, m + 4)
        agree = ((body[:, :, None] > 0) & (abs((body[:, :, None] - targets + 6) % 12 - 6) < 0.58)).all(axis=0)
        half = len(agree) // 2
        a, b = agree[:half].sum(axis=0).argmax(), agree[half:].sum(axis=0).argmax()
        first, second = int(targets[a]), int(targets[b])
        if (
            not 2 <= abs(first - second) <= 4
            or not min(first, second) <= m <= max(first, second)
            or not 36 <= min(first, second) <= max(first, second) <= 88
            or agree[:half, a].sum() < 5
            or agree[half:, b].sum() < 3
        ):
            continue
        edge = float(
            field.t[i]
            + 0.18 * field.step
            + 0.005 * (np.where(agree[:, a])[0][-1] + np.where(agree[:, b])[0][0])
        )
        onset = row['sourceStartSeconds']
        if edge - onset < 0.07 and i and second == left['midi'] == m and left['duration'] >= 0.75:
            # If the decoder waited for the return to the held pitch, a
            # matching neighbour must already be audible on the old gate.
            leadin = field.voiced[[0, 2], i - 1, -4:]
            heard = float(field.t[i - 1] + 0.18 * field.step + 0.01 * (len(agree) - 4))
            if (
                np.all(leadin > 0)
                and np.max(abs((leadin - first + 6) % 12 - 6)) < 0.58
                and clock[j - 1]['sourceStartSeconds'] + 0.15 < heard < clock[j - 1]['sourceEndSeconds']
                and onset - heard < field.step
            ):
                onset = heard
        if not onset + 0.07 < edge < row['sourceEndSeconds'] - 0.07:
            continue
        key = (i % 16, left['midi'] % 12, first % 12, second % 12, right['midi'] % 12)
        groups.setdefault(key, []).append((j, first, second, edge, int(agree[half:, b].sum()), onset))
    out, times = notes.copy(), clock.copy()
    selected = [
        x for group in groups.values() if len(group) >= 2 and max(r[4] for r in group) >= 5 for x in group
    ]
    for j, first, second, edge, _, onset in sorted(selected, reverse=True):
        n, row = notes[j], clock[j]
        tail = dict(n, id=n['id'] + '-inflection', midi=second, start=n['start'] + 0.25, duration=0.25)
        head = dict(n, midi=first, duration=0.25, slurTo=tail['id'])
        time = float(row['scoreStartSeconds'] + field.step)
        out[j : j + 1] = [head, tail]
        times[j : j + 1] = [
            dict(row, scoreEndSeconds=time, sourceStartSeconds=onset, sourceEndSeconds=edge),
            dict(row, noteId=tail['id'], scoreStartSeconds=time, sourceStartSeconds=edge),
        ]
        moves.append(dict(kind='answer-turn', notes=[n], times=[row], first=head, after=tail))
        if onset != row['sourceStartSeconds']:
            moves[-1].update(priorTime=clock[j - 1])
            times[j - 1] = dict(clock[j - 1], sourceEndSeconds=onset)
    return out, times


def _low_asides(field, notes, linked):
    """Isolated low interjections can map to one nominal note on a slide.

    Keep the pitch for undo. Distinguish a noisy pickup on the next
    vowel from two low spoken gestures separated by air.
    """
    body = [n['midi'] for n in notes if not n.get('vocalDelivery') and n['duration'] >= .5]
    if len(body) < 20:
        return set(), set()
    floor = np.percentile(body, 10) - 6
    marked, air = set(), set()
    for i, (a, b) in enumerate(zip(notes, notes[1:])):
        # A single aspirated pickup may get a low nominal pitch on both
        # decoders. Missing pitch alone isn't speech: require an audible
        # attack, a mostly unvoiced gap, then a clear new sung onset.
        if (a['midi'] <= floor and b['midi']-a['midi'] >= 7 and a['id'] not in linked
                and not a.get('vocalDelivery') and not b.get('vocalDelivery')
                and i and a['start']-_end(notes[i-1]) >= 1 and _end(a) == b['start']
                and a['duration'] in (.25, .5) and a['start']*4 % 1 == 0):
            start, stop = round(a['start']*4), round(b['start']*4)
            if (0 <= start < stop < len(field.t) and np.min(field.activity[:2, [start, stop]]) > 10
                    and max(abs(field.raw[:2, start]-a['midi'])) < .6
                    and np.min(np.mean(abs(field.voiced[:2, stop]-b['midi']) < .75, axis=1)) > .6):
                curve = field.voiced[:2, start:stop].reshape(2, -1)
                if (not np.any(abs(curve-a['midi']) < 1) and np.mean(curve[1] > 0) < .25
                        and np.mean(curve[0] > 0) < .5):
                    air.add(a['id'])
        if (max(a['midi'], b['midi']) > floor or abs(a['midi']-b['midi']) > 2
                or not .5 <= b['start']-_end(a) <= 3
                or (i and a['start']-_end(notes[i-1]) < 1)
                or (i+2 < len(notes) and notes[i+2]['start']-_end(b) < 1)):
            continue
        for n in (a, b):
            start, stop = round(n['start']*4), round(_end(n)*4)
            if (n['id'] in linked or n.get('vocalDelivery') or n['duration'] > .5
                    or stop > len(field.t) or start >= stop):
                break
            curve = field.voiced[:2, start:stop].reshape(2, -1)
            if np.min(np.sum(curve > 0, axis=1)) < 4:
                break
            # A short measurement on its own can just be an unvoiced consonant.
            # Require a coherent slide in the same direction on both tracks.
            changes = [row[row > 0][-1] - row[row > 0][0] for row in curve]
            if curve.shape[1] < 8 or np.prod(changes) <= 0 or max(map(abs, changes)) < 1.5:
                break
            windows = np.lib.stride_tricks.sliding_window_view(curve, 8, axis=1)
            if np.any((windows.min(axis=-1) > 0) & (np.ptp(windows, axis=-1) <= 1.0)):
                break
        else:
            marked.update((a['id'], b['id']))
    return marked | air, air


def _stressed_pitch(field, i, left, n, right, row):
    """A decoder may carry an unaccented repetition into a new consonant.

    Measure the pitch after the actual attack, inside this gate. Do not
    move its onset or predict an attack just because the next word repeats.
    """
    j = i + 1
    target = right['midi']
    if (j >= len(field.t) or n['start']*4 != i or n['duration'] != .5
            or left['midi'] != n['midi'] or not 1 <= abs(n['midi']-target) <= 4
            or _end(left) != n['start'] or _end(n) != right['start']
            or max(field.activity[:2, i]) >= 7 or min(field.activity[:2, j]) < 10
            or min(field.curve[:2, j, 1]) < 6 or np.ptp(field.peak[:2, j]) > .035
            or max(abs(field.core[:2, j]-target)) > .5):
        return
    onset = field.peak[0, j]
    if (row['sourceStartSeconds']+.08 <= onset <= row['sourceEndSeconds']-.08
            and (abs(field.voiced[:2, j]-target) <= .6).sum(axis=1).min() >= 5):
        return target


def _backing_tails(field, notes, clock, locked, moves):
    """A sustained backing note can take over the mix as the soloist breathes.

    Only release the lead when it is still finishing the previous vowel
    over that pitch, then goes quiet and returns with a distinct attack.
    The backing decode remains intact, including its original timestamps.
    """
    if field.core.shape[0] < 3 or field.raw.shape[0] < 3:
        return notes, clock
    keep = [True] * len(notes)
    for pos in range(1, len(notes) - 1):
        left, n = notes[pos - 1:pos + 1]
        pitch = n['midi']
        start = round(n['start'] * 4)
        if (not keep[pos - 1] or _end(left) != n['start'] or abs(left['midi'] - pitch) < 2
                or left.get('vocalDelivery') or n['id'] in locked
                or not 1 <= start < len(field.t) - 1 or start != n['start'] * 4
                or min(abs(field.raw[2, start - 1:start + 1] - pitch)) > .6
                or abs(field.core[1, start] - field.core[1, start - 1]) > 1.25
                or abs(field.core[1, start - 1] - left['midi']) > 1.5
                or abs(field.core[1, start] - pitch) < 1.5):
            continue
        end = pos + 1
        while (end < len(notes) and notes[end]['midi'] == pitch
               and _end(notes[end - 1]) == notes[end]['start']
               and notes[end]['start'] < n['start'] + 1
               and round(4 * notes[end]['start']) < len(field.t)
               and abs(field.raw[1, round(4 * notes[end]['start'])] - pitch) > .6):
            end += 1
        if end == len(notes) or any(v['id'] in locked for v in notes[pos:end]):
            continue
        stop = round(4 * notes[end]['start'])
        if (not start + 2 <= stop <= start + 4 or stop >= len(field.t)
                or _end(notes[end - 1]) != notes[end]['start'] or notes[end].get('vocalDelivery')
                or abs(field.raw[1, stop] - notes[end]['midi']) > .6
                or field.activity[1, stop] < 7 or np.any(field.raw[1, start:stop])
                or np.max(field.activity[:2, start]) >= 6
                or np.max(abs(field.core[[0, 2], start:start + 2] - pitch)) > .6
                or np.mean(field.voiced[1, start:stop] == 0) < .5):
            continue
        keep[pos:end] = [False] * (end - pos)
        moves.append(dict(kind='backing-tail', notes=notes[pos:end], times=clock[pos:end], after=None))
    return ([n for n, ok in zip(notes, keep) if ok], [t for t, ok in zip(clock, keep) if ok])


def articulate(field, notes, clock, report, isolated):
    """Articulate the steady solo path without using the other singer as a vote."""
    if (
        not _plain_take(field, notes, clock)
        or report.get('manualNoteEdits', 0) != 0
        or report.get('referenceNotesUsed', False) is not False
    ):
        return notes, clock, {}
    moves = []
    timing = {t['noteId']: t for t in clock}
    line = _held_return(field, _rows((notes, clock)), isolated, moves)
    timing.update({r['note']['id']: r['clock'] for r in line})
    linked = _linked(notes)
    # A certified overlap has two simultaneously sung pitches. The
    # foreground-only vote below would follow the ad lib back again.
    recovered = report.get('phraseRecovery', {}).get('events', [])
    linked.update(e['noteId'] for e in recovered if e.get('pairedAttack'))
    asides, air = _low_asides(field, notes, linked | {e['noteId'] for e in recovered})
    scale = _common(notes)
    protected = asides | {e['noteId'] for e in recovered}
    revised = _landing([r['note'] for r in line], timing, moves, field, steady=True, protected=protected)
    diction = _quick_diction(field)
    revised, landed = _connected_scoops(field, revised, timing, protected, diction, moves)
    linked.update(landed)
    out = []
    for j, n in enumerate(revised):
        prev = out[-1] if out else None
        after = revised[j + 1] if j + 1 < len(revised) else None
        key = n['id']
        if key in asides:
            spoken = dict(n, vocalDelivery='spoken')
            if key in air:
                spoken['unvoicedPickup'] = True
            moves.append(dict(kind='unpitched-aside', notes=[n], times=[timing[key]], after=spoken))
            out.append(spoken)
            continue
        if not prev or n.get('vocalDelivery') or prev.get('vocalDelivery'):
            out.append(n)
            continue
        t = n['start']
        i = round(t * 4)
        m = n['midi']
        if i >= len(field.t):
            out.append(n)
            continue
        x, y = timing[prev['id']], timing[key]
        attack = float(field.activity[0, i])
        novelty = float(field.novel[0, i])
        dip = float(field.curve[0, i, 1])
        connected = _end(prev) == t and y['sourceStartSeconds'] - x['sourceEndSeconds'] <= 0.05
        run = after and not after.get('vocalDelivery') and _end(n) == after['start']
        votes = field.core[:2, i]
        target = round(votes.mean())
        # A very short, automatically inferred release inside the same
        # decoder event does not require a new vowel. Keep real slurs.
        if (
            connected
            and prev.get('slurTo') == key
            and key == prev['id'] + '-turn'
            and not n.get('slurTo')
            and prev['duration'] >= 0.5
            and n['duration'] <= 0.25
            and not run
            and y['sourceEndSeconds'] - y['sourceStartSeconds'] < 0.18
            and x['sourceIds'] == y['sourceIds']
        ):
            last = dict(prev, duration=_end(n) - prev['start'])
            del last['slurTo']
            out[-1] = last
            timing[last['id']] = dict(
                x, sourceEndSeconds=y['sourceEndSeconds'], scoreEndSeconds=y['scoreEndSeconds']
            )
            moves.append(dict(kind='release', notes=[prev, n], times=[x, y], after=last))
            continue
        if key in linked or prev['id'] in linked:
            out.append(n)
            continue
        if (connected and prev['duration'] == n['duration'] == .5 and t * 4 == i
                and i >= 2 and prev['midi'] == m and min(field.activity[:2, i - 2]) >= 12
                and max(abs(field.raw[:2, i] - m)) < .55
                and max(abs(votes - m)) < .55
                and (len(out) == 1 or _end(out[-2]) < prev['start']
                     or (run and after['midi'] == m and after['duration'] == .25))):
            out.append(n)
            continue
        if (diction[i] and t * 4 == i and n['duration'] <= .5
                and np.any(abs(field.raw[:2, i] - m) < .65)
                and max(abs(votes - m)) < .8):
            out.append(n)
            continue
        # Preserve a short, clearly voiced return from an ornament. It
        # shouldn't disappear into a further slide towards the next note.
        returning = (len(out) > 1 and out[-2]['duration'] < .25
                     and _end(out[-2]) == prev['start'] and i > 0
                     and min((abs(field.voiced[:2, i - 1] - prev['midi']) < .65).sum(axis=1)) >= 9)
        if connected and not returning and _continuous(field, prev, n, x, y):
            last = dict(prev, midi=m, duration=_end(n) - prev['start'])
            moves.append(dict(kind='glide', notes=[prev, n], times=[x, y], after=last))
            out[-1] = last
            timing[last['id']] = dict(
                x,
                sourceEndSeconds=y['sourceEndSeconds'],
                scoreEndSeconds=y['scoreEndSeconds'],
                sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
            )
            continue
        # A short lead-in to a clearly stronger attack on the very same
        # vowel. The *next* consonant owns the pitch change.
        if (
            connected
            and run
            and after['id'] not in linked
            and n['duration'] <= 0.25
            and m == after['midi']
            and m != prev['midi']
            and abs(m - prev['midi']) <= 4
            and after['duration'] >= 0.5
            and attack < 8
            and dip < 4
            and i + 1 < len(field.t)
            and field.activity[0, i + 1] > attack + 3
            and field.curve[0, i + 1, 1] > 4
            and not (y['sourceEndSeconds'] - y['sourceStartSeconds'] >= 1.4 * field.step
                     and max(abs(field.raw[:2, i] - m)) < .55 and max(abs(votes - m)) < .6)
        ):
            last = dict(prev, duration=_end(n) - prev['start'])
            moves.append(dict(kind='approach', notes=[prev, n], times=[x, y], after=last))
            out[-1] = last
            timing[last['id']] = dict(
                x,
                sourceEndSeconds=y['sourceEndSeconds'],
                scoreEndSeconds=y['scoreEndSeconds'],
                sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
            )
            continue
        # Contour stitching can create a register jump within one vowel.
        # Demand a sustained octave from both pitch tracks, keeping the
        # earlier consonant and both original attack IDs for later review.
        if (
            connected
            and abs(m - prev['midi']) == 12
            and prev['duration'] <= 0.25
            and n['duration'] >= 0.5
            and x['sourceEndSeconds'] - x['sourceStartSeconds'] < 0.18
        ):
            begin = round(4 * prev['start'])
            high = field.core[:2, begin : begin + 2]
            observed = [p for p in (m, prev['midi']) if high.size == 4 and np.max(np.abs(high - p)) < 0.65]
            # If both notes quantise to one cell, a strong first attack
            # belongs to the retained note, not to the spurious octave.
            one_onset = i == begin and all(
                abs(peak - x['sourceStartSeconds']) < 0.04 for peak in field.peak[:2, begin]
            )
            if observed and (one_onset or max(field.activity[0, begin : i + 1]) < 10):
                last = dict(prev, midi=observed[0], duration=_end(n) - prev['start'])
                moves.append(dict(kind='register', notes=[prev, n], times=[x, y], after=last))
                out[-1] = last
                timing[last['id']] = dict(
                    x,
                    sourceEndSeconds=y['sourceEndSeconds'],
                    scoreEndSeconds=y['scoreEndSeconds'],
                    sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
                )
                continue
        # A fading fall at the end of a word can trigger a separate gate.
        # Require a drop on both channels, no fresh onset and a real rest.
        fade = (
            connected
            and i > 0
            and (not after or after['start'] - _end(n) >= 0.5)
            and 0 < prev['midi'] - m <= 3
            and prev['duration'] >= 0.5
            and n['duration'] <= 0.25
            and y['sourceEndSeconds'] - y['sourceStartSeconds'] < 0.18
            and max(field.activity[:2, i]) < 8
            and max(field.curve[:2, i, 1]) < 4
            and min(field.curve[:2, i - 1, 5] - field.curve[:2, i, 5]) >= 4
        )
        pulse = _repeated_pulse(out, n)
        # Two soft syllables just after a breath can lead into a louder
        # bend. Count independent decoder onsets, not the slur's two heads.
        if (connected and run and i > 0 and t*4 == i and prev['duration'] == n['duration'] == .25
                and prev['midi'] == m == after['midi'] and after.get('slurTo')
                and (len(out) == 1 or prev['start']-_end(out[-2]) >= .5)
                and x['sourceIds'] and y['sourceIds'] and set(x['sourceIds']).isdisjoint(y['sourceIds'])
                and np.max(abs(field.raw[:2, i-1:i+1]-m)) < .55
                and np.min(field.novel[:2, i]) > 2
                and np.max(abs(field.core[:2, i-1:i+1]-m)) < .65):
            pulse = True
        micro = min(n['duration'], prev['duration']) < 0.25
        quiet = attack < 8 and (
            novelty < 4
            or n['duration'] <= 0.25
            and dip < 2
            and attack < 5
            and t % 0.5
            or not run
            and novelty < 6
            and t % 1
            and n['duration'] <= 0.5
        )
        # A shallow gain ripple at a phrase end need not be a syllable.
        # Protect articulated runs, fresh changes of vowel and real gaps.
        if (not pulse and connected and prev['midi'] == m and after
                and after['start']-_end(n) >= .5 and n['duration'] >= .5 and i > 0
                and max(field.novel[:2, i]) < 5 and max(field.activity[:2, i]) < 8
                and np.all(abs(field.voiced[:2, i-1:i+1]-m) <= .65)):
            quiet = True
        # A soft repeated gate can precede the actual consonant. Require
        # a steady vowel across the gate, a later release, then a clear
        # attack on both tracks. Preserve dense syllables and real gaps.
        if (connected and run and not diction[i] and prev['midi'] == m == after['midi']
                and prev['duration'] == .25 and n['duration'] == .5
                and t * 4 == i and i + 2 < len(field.t)
                and np.max(field.activity[:2, i:i + 2]) < 4
                and max(field.curve[:2, i, 1]) < 2 and max(field.novel[:2, i]) < 8
                and np.all(abs(field.voiced[:2, i] - m) < .65)
                and min((field.voiced[:2, i + 1] == 0).sum(axis=1)) >= 3
                and min(field.activity[:2, i + 2]) >= 12):
            quiet = True
        tail = (connected and run and m == prev['midi'] and after['id'] not in linked
                and _tail_before_change(field, i, prev, n, after))
        if fade or tail or (
            connected and m == prev['midi'] and not pulse and (_one_vowel(field, x, y) if micro else quiet)
        ):
            last = dict(prev, duration=_end(n) - prev['start'])
            moves.append(dict(kind='fade' if fade else 'held', notes=[prev, n], times=[x, y], after=last))
            out[-1] = last
            timing[last['id']] = dict(
                x,
                sourceEndSeconds=y['sourceEndSeconds'],
                scoreEndSeconds=y['scoreEndSeconds'],
                sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
            )
            continue
        arrival = (_stressed_pitch(field, i, prev, n, after, y) if run and after['id'] not in linked else None)
        if arrival is None:
            arrival = _arriving_pitch(field, out, n, after, scale)
        if arrival is not None:
            candidate = dict(n, midi=arrival)
            moves.append(dict(kind='arrival', notes=[n], times=[y], after=candidate))
            n = candidate
        elif (
            n['duration'] <= .5
            and i < 4 * _end(n)
            and not (i < t * 4 and np.all(abs(field.voiced[:2, i, -6:] - m) < .65))
            and 0 < abs(target - m) <= 4
            and max(abs(votes - target)) < 0.55
            # The first sixteenth may still be the approach to a
            # different, sustained pitch in the second half of the note.
            and not (n['duration'] == .5 and i + 1 < len(field.t)
                     and max(abs(field.core[:2, i + 1] - m)) < .6
                     and (not np.any(field.raw[:2, i + 1] > 0)
                          or (min(field.activity[:2, i]) >= 16
                              and max(field.activity[:2, i + 1]) < 9)))
            and target % 12 in scale
            and (
                min(abs(field.raw[:2, i] - target)) < 0.55
                or m % 12 not in scale
                and run
                and target == after['midi']
            )
        ):
            candidate = dict(n, midi=int(target))
            moves.append(dict(kind='center', notes=[n], times=[y], after=candidate))
            n = candidate
        out.append(n)
    locked = _linked(out) | landed | {n['id'] for n in out if n.get('vocalDelivery')}
    locked.update(e['noteId'] for e in report.get('phraseRecovery', {}).get('events', []))
    out = _close_tails(field, out, timing, locked, moves)
    times = [timing[n['id']] for n in out]
    out, times = _inside(field, out, times, locked, moves, steady=True, diction=diction)
    out, times = _echo_turns(field, out, times, moves)
    _turns(field, out, times, moves)
    out, times = _backing_tails(field, out, times, locked | _linked(out), moves)
    if not _rows((out, times)):
        raise ValueError('Invalid articulation clock')
    return out, times, dict(version=VERSION, moves=moves, manualNoteEdits=0, referenceNotesUsed=False)


def spell(field, notes, clock, grid, report, pair):
    moves = []
    locked = _linked(notes) | {n['id'] for n in notes if n.get('vocalDelivery')}
    locked.update(e['noteId'] for e in report.get('phraseRecovery', {}).get('events', []))
    if not _rows((notes, clock)):
        return notes, clock, {}
    timing = {t['noteId']: t for t in clock}
    revised = _landing(notes, timing, moves, field) if field.step >= 0.18 else notes
    revised = _unvoiced_release(field, revised, timing, locked, moves)
    out, times = _phrase(field, revised, timing, _common(notes), locked, moves)
    out, times = _inside(field, out, times, locked, moves)
    _turns(field, out, times, moves)
    if not _rows((out, times)):
        raise ValueError('Bad phrase clock')
    return out, times, dict(version=VERSION, moves=moves, referenceNotesUsed=False, manualNoteEdits=0)


def refine(directory, notes, clock, grid, meter, mixed, lead, report, pair, check):
    """A separate pulse model for elastic, untexted melody on a steady beat."""
    if (
        not mixed
        or not lead
        or meter != [4, 4]
        or grid.get('timeSignature') != meter
        or len(notes) < 32
        or not 50 <= grid['bpm'] <= 60 / 0.72
        or grid.get('beatInlierFraction', 0) < 0.65
        or grid.get('beatResidualMedianSeconds', 1) > 0.035
        or not abs(report['phaseSeconds']) < 0.09
        or report.get('manualNoteEdits') != 0
        or report.get('referenceNotesUsed') is not False
        or report.get('syllables')
        or report.get('phraseRecovery', {}).get('events')
        or not _rows((notes, clock))
        or any(t.get('wordId') is not None for t in clock)
        or any(
            n.get(tag)
            for n in notes
            for tag in ('lyric', 'vocalDelivery', 'tieTo', 'locked', 'sourceTuplet', 'ornament', 'graceBefore')
        )
    ):
        return
    for n, t in zip(notes, clock, strict=True):
        if t['noteId'] != n['id']:
            return
        for key, pos in [('scoreStartSeconds', n['start']), ('scoreEndSeconds', _end(n))]:
            if abs(t[key] - grid['offsetSeconds'] - pos * 60 / grid['bpm']) > 0.001:
                return
    field = vocal_grid.measure(
        directory, grid, report['phaseSeconds'], mixed, lead, check, hashes=pair['stemSha256']
    )
    positions = np.rint(np.array([n['start'] for n in notes]) * 4).astype(int)
    if positions[-1] >= len(field.t):
        return
    hits = abs(field.core[:2, positions] - [n['midi'] for n in notes]) < 1.0
    if hits.all(axis=0).mean() < 0.50:
        return
    revised, timing, proof = spell(field, notes, clock, grid, report, pair)
    if proof and _plain_take(field, revised, timing):
        # A score slot is not evidence of an additional attack. Resolve the
        # singer's continuous vowel separately from its note boundaries.
        curve, boundary = sung_edges.measure_boundary(directory, pair['stemSha256']['vocals'], check)
        locked = _linked(revised)
        extra = []
        edges = sung_edges.lift_turns(field, revised, timing, locked, _common(revised), extra)
        edges, times = sung_edges.recover(field, edges, timing, locked, extra, curve)
        edges, times = sung_edges.held_landings(field, edges, times, locked, extra)
        edges, times = sung_edges.connect(field, edges, times, _linked(edges) | locked, extra, _one_vowel)
        if extra and _plain_take(field, edges, times):
            revised, timing = edges, times
            proof['moves'].extend(extra)
        from .voice_landings import reattacks

        revised, timing, repeats = reattacks(field, revised, timing, (mixed, lead))
        proof['moves'].extend(repeats)
        proof['textFreeBoundary'] = boundary
    if proof.get('moves'):
        proof.update(
            mixedContourSha256=vocal_grid.contour_digest(mixed), incoming=len(notes), outgoing=len(revised)
        )
        return revised, timing, proof
