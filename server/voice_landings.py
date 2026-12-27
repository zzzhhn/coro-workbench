"""Find a target for a clipped syllable or a release without a new consonant.

Work entirely inside a fresh solo decode. Compare separately decoded notes
with the short-time contours in both the foreground and vocal mix. Never
use the accompaniment's key or nearest chord to infer a singer's pitch.
"""

import numpy as np

from .sung_phrasing import _linked, _plain_take


def _run(track, pitch, tol=0.57):
    mask = np.abs(track - pitch) < tol
    widths = np.diff(np.flatnonzero(np.diff(np.r_[False, mask, False].astype(int))))[::2]
    return max(widths, default=0)


def _attack(f, j, pitch):
    return np.all(np.abs(f.raw[:2, j] - pitch) < 0.55) and np.all(
        np.abs(f.lag[:2, j] - f.shift) < 0.45 * f.step
    )


def _pickup(f, notes, rows, i, j):
    # An aspirate can leave just a few frames of false low pitch.
    # Require two separate, closely following consonants on the same
    # plateau and an audible approach to it on *this* onset.
    n, a, b = notes[i : i + 3]
    row = rows[i]
    if (
        row.get('onsetEvidence') != 'spectral'
        or n['duration'] != 0.25
        or not 0.06 <= row['sourceEndSeconds'] - row['sourceStartSeconds'] <= 0.14
        or a['start'] != n['start'] + 0.25
        or a['duration'] != 0.25
        or b['start'] != a['start'] + 0.25
        or b['midi'] != a['midi']
        or b['duration'] < 0.25
        or not 3 <= abs(a['midi'] - n['midi']) <= 7
        or np.any(f.raw[:2, j])
        or not _attack(f, j + 1, a['midi'])
        or not _attack(f, j + 2, a['midi'])
    ):
        return
    if min(f.activity[:2, j]) < 5:
        return
    for track in f.voiced[:2, j : j + 3]:
        if (
            _run(track[0], n['midi'], 0.8) >= 5
            or np.count_nonzero(track[0] == 0) < 3
            or min(_run(x, a['midi']) for x in track[1:]) < 7
        ):
            return
        into = abs(track[0, -3:] - a['midi'])
        if max(into) > 1.6 or into[-1] >= 0.85 or into[0] < into[-1]:
            return
    return a['midi']


def _target(f, n, row, j):
    # A decoder may put the average of a slide between two scale
    # degrees. Require the isolated singer to land, sing the target
    # as an event, and hold it on both pitch tracks.
    if n['duration'] != 0.5 or row.get('onsetEvidence') == 'spectral' or len(row['sourceIds']) != 1:
        return
    k = next(
        (
            i
            for i in f.rawix[0, j : j + 2]
            if i >= 0 and abs(f.events[0][i]['start'] - row['sourceStartSeconds']) < 0.002
        ),
        -1,
    )
    if k < 0:
        return
    raw = f.events[0][k]
    m = n['midi']
    a, b = row['sourceStartSeconds'], row['sourceEndSeconds']
    if (
        abs(raw['end'] - b) > 0.002
        or abs(raw['midiFloat'] - m) > 0.51
        or not 0.18 <= b - a <= 0.47
        or not f.t[j] <= a < f.t[j] + f.step
        or not f.t[j + 1] <= b <= f.t[j + 3]
    ):
        return
    index = f.rawix[1, j + 1]
    if index < 0:
        return
    landing = f.events[1][index]
    p = round(landing['midiFloat'])
    if (
        abs(p - m) != 1
        or abs(landing['midiFloat'] - p) > 0.28
        or not 0 < p < 128
        or not a + 0.04 <= landing['start'] <= b - 0.1
        or abs(landing['end'] - b) > 0.045
    ):
        return
    for track in f.voiced[:2, j : j + 2]:
        if _run(track.ravel(), m) >= 6 or _run(track[1], p, 0.47) < 8:
            return
        first = track[0][track[0] > 0]
        approach = (first - p) * np.sign(m - p)
        if np.count_nonzero(approach > 1.6) < 5 or np.any(approach < -0.55):
            return
    return p


def _fall(f, row, j, a, n, curve):
    # The isolated vocal has already released. A last short pitch
    # in the mix can be the tail of the vowel falling away, not a
    # separately articulated syllable.
    s, e = row['sourceStartSeconds'], row['sourceEndSeconds']
    if (
        curve is None
        or n['duration'] > 0.5
        or a['duration'] < 0.5
        or row.get('onsetEvidence') == 'spectral'
        or a['start'] + a['duration'] != n['start']
        or not 1 <= a['midi'] - n['midi'] <= 3
        or not 0.08 <= e - s <= 0.19
        or f.rawix[0, j] < 0
        or np.any(f.rawix[1:, j : j + 2] >= 0)
        or abs(f.raw[0, j] - n['midi']) > 0.55
        or np.max(f.activity[:2, j]) > 5
    ):
        return False
    ts, energy = curve
    u, v = np.searchsorted(ts, [s - 0.06, s + 0.06])
    if v - u < 2 or not np.max(energy[u:v]) <= 0.032:
        return False
    for prev, body, tail in f.voiced[:2, j - 1 : j + 2]:
        if _run(prev, a['midi']) < 8 or _run(body, n['midi']) >= 9 or _run(tail, n['midi']) >= 4:
            return False
        slide = body[body > 0]
        if len(slide) < 5 or slide[0] < n['midi'] - 0.1 or slide[-1] >= n['midi'] - 0.8:
            return False
    return True


def resolve(field, notes, rows, curve):
    if not notes or not _plain_take(field, notes, rows) or field.voiced.shape[-1] < 8:
        return notes, rows, []
    locked = _linked(notes) | {n['id'] for n in notes if n.get('vocalDelivery')}
    result, clocks, moves = [], [], []
    for i, (n, r) in enumerate(zip(notes, rows)):
        result.append(n)
        clocks.append(r)
        j = round(n['start'] * 4)
        if n['id'] in locked or n['start'] % 0.25 or j < 1 or j + 3 >= len(field.t):
            continue
        p = _target(field, n, r, j)
        kind = 'slide-target'
        if p is None and i + 2 < len(notes) and not any(x['id'] in locked for x in notes[i + 1 : i + 3]):
            p = _pickup(field, notes, rows, i, j)
            kind = 'voiced-pickup'
        if p is not None:
            result[-1] = dict(n, midi=p)
            moves.append(dict(kind=kind, notes=[n], times=[r], after=result[-1]))
            continue
        if (
            i == 0
            or notes[i - 1]['id'] in locked
            or result[-2] is not notes[i - 1]
            or (i + 1 < len(notes) and notes[i + 1]['start'] < n['start'] + n['duration'] + 0.5)
            or abs(rows[i - 1]['sourceEndSeconds'] - r['sourceStartSeconds']) > 0.02
            or not _fall(field, r, j, notes[i - 1], n, curve)
        ):
            continue
        a = notes[i - 1]
        prev = rows[i - 1]
        merged = dict(a, duration=a['duration'] + n['duration'])
        result[-2:] = [merged]
        clocks[-2:] = [
            dict(
                prev,
                sourceEndSeconds=r['sourceEndSeconds'],
                scoreEndSeconds=r['scoreEndSeconds'],
                sourceIds=list(dict.fromkeys(prev['sourceIds'] + r['sourceIds'])),
            )
        ]
        moves.append(dict(kind='release', notes=[a, n], times=[prev, r], after=merged))
    if not moves or not _plain_take(field, result, clocks):
        return notes, rows, []
    return result, clocks, moves
