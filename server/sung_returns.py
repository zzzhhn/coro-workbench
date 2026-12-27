"""Syllable boundaries in continuous runs and layered repeated lines."""

from collections import defaultdict
import numpy as np

from .sung_edges import _split, measure_boundary
from .sung_phrasing import _plain_take, _linked


def peaks(curve, t, span):
    x, y = curve
    a, b = np.searchsorted(x, [t - span, t + span])
    if b <= a:
        return (t, 0.0)
    i = a + int(np.argmax(y[a:b]))
    return float(x[i]), float(y[i])


def _runs(f, line, rows, curve, locked):
    # A mouth can articulate several different vowels while both legato
    # pitch trackers return just one attack per pitch. One weak boundary
    # within a held pitch alone is not sufficient.
    hits = {}
    for i, (n, y) in enumerate(zip(line, rows)):
        if (
            i == 0
            or n['id'] in locked
            or n['duration'] < 0.50
            or n['start'] % 0.25
            or len(y['sourceIds']) != 1
            or y.get('onsetEvidence') == 'spectral'
        ):
            continue
        j = round(4 * n['start'])
        m = n['midi']
        if j + 1 >= len(f.t):
            continue
        t = f.t[j + 1]
        if not y['sourceStartSeconds'] + 0.105 < t < y['sourceEndSeconds'] - 0.105:
            continue
        a, b = peaks(curve, t + f.shift, 0.25 * f.step)
        # Timbral change on both paths, next to the same sustained pitch.
        if (
            b < 0.035
            or min(f.novel[:2, j + 1]) < 8.0
            or min(f.activity[:2, j + 1]) < 3.0
            or max(abs(f.core[:2, j + 1] - m)) > 0.55
            or max(abs(f.core[:2, j] - m)) > 0.7
            or min((abs(f.voiced[:2, j + 1] - m) < 0.75).mean(axis=1)) < 0.55
        ):
            continue
        hits[i] = (a, b, 'vowel-sequence')
    split = {}
    for i in hits:
        if (
            i + 1 in hits
            and line[i]['duration'] == 0.5
            and line[i + 1]['duration'] >= 1
            and line[i + 1]['start'] == line[i]['start'] + 0.5
            and 0 < abs(line[i + 1]['midi'] - line[i]['midi']) <= 3
            and rows[i + 1]['sourceStartSeconds'] - rows[i]['sourceEndSeconds'] < 0.025
        ):
            split[i] = hits[i]
            split[i + 1] = hits[i + 1]
    return split


def _layered(f, line, rows, curve, locked, registers):
    # In an octave stack the lower part can mask a consonant upstairs.
    # Require a second attack at the same subdivision on independent
    # returns plus a break in the backing voicing, not just a pitch flip.
    groups = defaultdict(list)
    changed = {q['noteId'] for q in registers if q['after'] != q['before']}
    for i in range(1, len(line) - 1):
        x, n, b = line[i - 1 : i + 2]
        if (
            n['id'] in locked
            or n['id'] not in changed
            or x['id'] in locked
            or b['id'] in locked
            or n['midi'] != x['midi']
            or n['duration'] != 0.5
            or min(x['duration'], b['duration']) < 0.5
            or n['start'] % 0.25
            or x['start'] + x['duration'] != n['start']
            or n['start'] + 0.5 != b['start']
            or not 0 < abs(n['midi'] - b['midi']) <= 4
        ):
            continue
        j = int(4 * n['start'])
        if j + 1 >= len(f.t):
            continue
        t = f.t[j + 1]
        a, p = peaks(curve, t + f.shift, 0.5 * f.step)
        if (
            not rows[i]['sourceStartSeconds'] + 0.08 < a < rows[i]['sourceEndSeconds'] - 0.09
            or abs(f.raw[2, j] - (n['midi'] - 12)) > 0.7
            or min(f.novel[[0, 2], j + 1]) < 6
            or max(f.activity[[0, 2], j + 1]) > 9
            or p < 0.022
            or not np.any(f.voiced[2, j : j + 2] == 0)
            or (abs(f.voiced[2, j] - n['midi'] + 12) < 0.75).sum() < 5
        ):
            continue
        groups[(n['midi'], b['midi'])].append((i, a, p))
    return {
        i: (a, p, 'layered-unison')
        for g in groups.values()
        if len(g) > 1
        for i, a, p in g
        if any(abs(a - z) > 4 for _, z, _ in g)
    }


def _turns(f, notes, rows, locked):
    # A returning half step struck as the previous sung pitch repeats.
    # A single pitch spike, swell or slow vibrato cannot propose a turn.
    out = {}
    for i in range(1, len(notes) - 1):
        h, n, b = notes[i - 1 : i + 2]
        m = n['midi']
        if (
            n['id'] in locked
            or m != h['midi']
            or n['duration'] != 0.5
            or n['start'] % 0.25
            or h['start'] + h['duration'] != n['start']
            or b['start'] != n['start'] + 0.5
            or not 0 < abs(m - b['midi']) <= 3
        ):
            continue
        j = round(n['start'] * 4)
        if j + 1 >= len(f.t) or min(f.activity[:2, j]) < 12:
            continue
        elev = 1 if m > b['midi'] else -1
        f0 = elev * (f.voiced[:2, j : j + 2] - m)
        if (
            np.min((np.abs(f0[:, 1]) < 0.42).mean(axis=1)) > 0.75
            and np.min((np.abs(f0[:, 0] - 1) < 0.45).sum(axis=1)) >= 5
            and np.max(np.abs(f0)) < 1.35
            and np.max(np.abs(np.diff(f0[:, 0], axis=-1))) < 0.75
            and np.min(f0[:, 0].max(axis=1)) >= 0.80
            and 0 < m + elev < 128
        ):
            tm = float(f.t[j + 1] + f.shift)
            if rows[i]['sourceStartSeconds'] + 0.08 < tm < rows[i]['sourceEndSeconds'] - 0.08:
                out[i] = (tm, 0.0, 'return-step', m + elev)
    return out


def resolve(f, notes, rows, curve, registers):
    if not _plain_take(f, notes, rows) or notes[-1]['start'] * 4 >= len(f.t):
        return notes, rows, []
    locked = _linked(notes) | {n['id'] for n in notes if n.get('vocalDelivery')}
    chosen = _turns(f, notes, rows, locked)
    if curve is not None:
        chosen.update(_runs(f, notes, rows, curve, locked))
        chosen.update(_layered(f, notes, rows, curve, locked, registers))
    out = []
    timing = []
    moves = []
    for i, (n, y) in enumerate(zip(notes, rows)):
        if i not in chosen:
            out.append(n)
            timing.append(y)
            continue
        t, v, kind, *turn = chosen[i]
        j = round(n['start'] * 4) + 1
        if not y['sourceStartSeconds'] + 0.070 < t < y['sourceEndSeconds'] - 0.070:
            out.append(n)
            timing.append(y)
            continue
        children, clocks = _split(n, y, j / 4, float(f.t[j]), t, '-syllable')
        if turn:
            children[0].update(midi=int(turn[0]), slurTo=children[1]['id'])
            clocks[1]['onsetEvidence'] = 'spectral'
        out.extend(children)
        timing.extend(clocks)
        moves.append(dict(kind=kind, notes=[n], times=[y], after=children, edge=v))
    if not _plain_take(f, out, timing):
        return notes, rows, []
    return out, timing, moves


def review(directory, notes, clock, grid, mixed, lead, report, pair, check):
    """Final check before voice identity, downstream anchoring and text.

    No opening samples or masked words. Keep all source IDs in the receipt.
    This branch is only for a reliable independent foreground. A joint
    hypothesis with overlapping soloists has a different identity contract.
    """
    from . import sung_answers, vocal_grid, voice_landings
    from .vocal_syllables import _receipts

    syllables = report.get('syllables', {})
    if (
        syllables.get('path') != 'foreground'
        or syllables.get('status') != 'measured'
        or syllables.get('openingTiming')
        or report.get('manualNoteEdits') != 0
        or report.get('referenceNotesUsed') is not False
        or not notes
        or not mixed
        or not lead
    ):
        return
    f = vocal_grid.measure(
        directory, grid, report['phaseSeconds'], mixed, lead, check, hashes=pair['stemSha256']
    )
    if not _plain_take(f, notes, clock):
        return
    revised, timing, responses = sung_answers.resolve(directory, f, notes, clock, check)
    changes = report.get('stereoRegisters', {}).get('changes', [])
    curve, status = measure_boundary(directory, pair['stemSha256']['vocals'], check)
    updated, times, syllables = resolve(f, revised, timing, curve, changes)
    updated, times, landings = voice_landings.resolve(f, updated, times, curve)
    updated, times, repeats = voice_landings.reattacks(f, updated, times, (mixed, lead))
    landings.extend(repeats)
    decisions = {
        'version': 'sung-returns-3',
        'landings': landings,
        'responses': responses,
        'syllables': syllables,
        'boundary': status,
        'referenceNotesUsed': False,
        'manualNoteEdits': 0,
    }
    if not responses and not syllables and not landings:
        return notes, clock, dict(sungReturns=decisions)
    carried = _receipts(
        report, {n['id']: n for n in notes}, {w['noteId']: w for w in clock}, updated, times, {}
    )
    if carried:
        decisions.update(
            beforeRecovery=report['phraseRecovery'], beforeSwitches=report.get('refrainSwitches', [])
        )
    return updated, times, dict(carried, sungReturns=decisions, scoreNotes=len(updated))
