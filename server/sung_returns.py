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


def _pulse_witnesses(f):
    """Index fully articulated runs by the step out of the unison, in any key."""
    starts = defaultdict(list)
    if not hasattr(f, 'raw'):
        return starts
    pitch = np.rint(f.raw[0]).astype(int)
    sounded = (pitch > 0) & (abs(f.raw[:2] - pitch) < .55).all(axis=0)
    sounded &= (abs(f.core[:2] - pitch) < .7).all(axis=0)
    changes = np.diff(pitch)
    for k in np.flatnonzero((abs(changes) <= 4) & (changes != 0)):
        if k >= 4 and sounded[k-4:k+2].all() and not changes[k-4:k].any():
            starts[changes[k]].append(k - 4)
    return starts


def _soft_entries(f, notes, rows, curve, locked):
    """Check consonants inside sustained attacks without imposing a grid on every vowel."""
    found = {}
    witnesses = _pulse_witnesses(f)

    def boundary(idx, slot, pitch):
        n, row = notes[idx], rows[idx]
        if (n['id'] in locked or row.get('onsetEvidence') == 'spectral'
                or slot >= len(f.t) or max(abs(f.core[:2, slot] - pitch)) > .6
                or min((abs(f.voiced[:2, slot] - pitch) < .65).sum(axis=1)) < 7):
            return
        t, p = peaks(curve, f.t[slot] + f.shift, f.step / 3)
        # A consonant edge can slightly precede the onset of the vowel.
        # Use the measured attack if both tracks place it just after that edge.
        attacks = f.peak[:2, slot]
        if np.all((attacks >= t) & (attacks <= t + .045)) and np.ptp(attacks) < .025:
            t = float(attacks.mean())
        if row['sourceStartSeconds'] + .08 < t < row['sourceEndSeconds'] - .08:
            return t, p

    # A repeated rhythmic figure only proposes boundaries. Verify the
    # actual local pitch, vowel change and consonant in each carrier.
    for i, (a, b, c, d) in enumerate(zip(notes, notes[1:], notes[2:], notes[3:])):
        m = a['midi']
        k = round(4 * a['start'])
        if (not witnesses or a['start'] * 4 != k or k + 5 >= len(f.t)
                or a['duration'] != .5 or b['duration'] != .5 or c['duration'] != .25
                or b['start'] != a['start'] + .5 or c['start'] != b['start'] + .5
                or d['start'] != c['start'] + .25 or b['midi'] != m or c['midi'] != m
                or any(n['id'] in locked for n in (a, b, c, d))
                or sum(abs(s - k) >= 8 for s in witnesses.get(d['midi'] - m, [])) < 2
                or np.max(abs(f.raw[:2, k:k+5:2] - m)) > .55):
            continue
        x, y = boundary(i, k + 1, m), boundary(i + 1, k + 3, m)
        if (x and y and min(x[1], y[1]) >= .025 and np.min(f.novel[:2, k+1:k+4:2]) >= 3):
            found[i] = (*x, k + 1, m, m)
            found[i + 1] = (*y, k + 3, m, m)

    for i in range(1, len(notes) - 1):
        left, n, right = notes[i - 1:i + 2]
        if (n['start'] % .25 or n['duration'] not in (.75, 1)
                or left.get('vocalDelivery') or right.get('vocalDelivery')):
            continue
        j = round(n['start'] * 4) + 2
        if j >= len(f.t):
            continue
        m, target = n['midi'], right['midi']
        breath = left['start'] + left['duration'] + .5 <= n['start']
        # A breath/noise at entry can obscure the pitch of the first vowel.
        # Require sustained, different plateaus either side of the change.
        before = round(f.core[:2, j - 1].mean())
        if (breath and n['duration'] == 1 and 1 <= abs(before - m) <= 4
                and min(abs(f.core[:2, j - 2] - m)) > 1
                and max(abs(f.core[:2, j - 1] - before)) < .5
                and min((abs(f.voiced[:2, j - 1] - before) < .65).sum(axis=1)) >= 10
                and min(f.novel[:2, j]) >= 6):
            change = boundary(i, j, m)
            if change and change[1] >= .025:
                found[i] = (*change, j, int(before), m)
            continue
        if min(f.activity[:2, j - 2]) < 12:
            continue
        if not breath and not (n['duration'] == 1 and hasattr(f, 'raw')
                               and max(abs(f.raw[:2, j] - m)) < .55
                               and min(f.novel[:2, j]) >= 4):
            continue
        if n['duration'] == 1:
            hit = boundary(i, j, m)
            if (not hit or hit[1] < .035 or min(f.novel[:2, j]) < 3
                    or max(abs(f.core[:2, j - 1] - m)) > .6
                    or (m == target and right['duration'] > .25)):
                continue
            found[i] = (*hit, j, m, m)
        elif (right['duration'] == .5 and right['start'] == n['start'] + .75 and i + 2 < len(notes)
              and notes[i + 2]['start'] == right['start'] + .5
              and notes[i + 2]['midi'] == target and 1 <= abs(target - m) <= 5
              and min(f.novel[:2, j]) >= 10):
            a, b = boundary(i, j, target), boundary(i + 1, j + 2, target)
            if a and b and a[1] >= .03 and b[1] >= .04:
                found[i] = (*a, j, m, target)
                found[i + 1] = (*b, j + 2, target, target)
    return found


def resolve(f, notes, rows, curve, registers):
    if not _plain_take(f, notes, rows) or notes[-1]['start'] * 4 >= len(f.t):
        return notes, rows, []
    locked = _linked(notes) | {n['id'] for n in notes if n.get('vocalDelivery')}
    chosen = _turns(f, notes, rows, locked)
    entries = {}
    if curve is not None:
        chosen.update(_runs(f, notes, rows, curve, locked))
        chosen.update(_layered(f, notes, rows, curve, locked, registers))
        entries = _soft_entries(f, notes, rows, curve, locked | {notes[i]['id'] for i in chosen})
    out = []
    timing = []
    moves = []
    for i, (n, y) in enumerate(zip(notes, rows)):
        if i not in chosen and i not in entries:
            out.append(n)
            timing.append(y)
            continue
        if i in entries:
            t, v, j, first, pitch = entries[i]
            kind, turn = 'soft-entry', []
        else:
            t, v, kind, *turn = chosen[i]
            j = round(n['start'] * 4) + 1
        if not y['sourceStartSeconds'] + 0.070 < t < y['sourceEndSeconds'] - 0.070:
            out.append(n)
            timing.append(y)
            continue
        children, clocks = _split(n, y, j / 4, float(f.t[j]), t, '-syllable')
        if i in entries:
            children[0]['midi'] = first
            children[1]['midi'] = pitch
        if turn:
            children[0].update(midi=int(turn[0]), slurTo=children[1]['id'])
            clocks[1]['onsetEvidence'] = 'spectral'
        out.extend(children)
        timing.extend(clocks)
        moves.append(dict(kind=kind, notes=[n], times=[y], after=children, edge=v))
    if not _plain_take(f, out, timing):
        return notes, rows, []
    return out, timing, moves


def _answer_receipt(recovery, responses, notes, clock):
    """Carry a verified response through the ordinary ownership check.

    The backing branch is expected to dominate an exposed answer. Only
    certify a whole line that survived subsequent edits exactly as heard.
    Neither a spectral pickup nor a held-over note inherits this evidence.
    """
    from .lead_recovery import VERSION

    if (not recovery or recovery.get('version') != VERSION
            or recovery.get('referenceNotesUsed') is not False):
        return
    active = {n['id']: (n, t) for n, t in zip(notes, clock, strict=True)}
    events = {e['noteId']: e for e in recovery['events']}
    phrases = list(recovery['phrases'])
    for proof in responses:
        if proof.get('kind') != 'exposed-answer' or proof['before'] or len(proof['after']) < 3:
            continue
        group = []
        for n, e in zip(proof['after'], proof['observations'], strict=True):
            key = n['id']
            current, t = active.get(key, (None, None))
            if (current != n or key in events or n['midi'] != e['midi']
                    or t['sourceIds'] != [e['mixed'], e['source']] or t.get('fallback') is not False
                    or t['sourceStartSeconds'] != e['start'] or t['sourceEndSeconds'] != e['end']):
                break
            group.append(dict(noteId=key, midi=n['midi'], startBeat=n['start'],
                              endBeat=n['start'] + n['duration'], startSeconds=e['start'],
                              endSeconds=e['end'], sourceIds=t['sourceIds'], exposedAnswer=True))
        else:
            events.update((e['noteId'], e) for e in group)
            phrases.append(dict(startSeconds=group[0]['startSeconds'], endSeconds=group[-1]['endSeconds'],
                                noteCount=len(group), kind='exposed-answer'))
    if len(phrases) > len(recovery['phrases']):
        return dict(recovery, events=[events[k] for k in active if k in events],
                    phrases=sorted(phrases, key=lambda p: p['startSeconds']))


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
        'version': 'sung-returns-4',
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
    if responses:
        receipt = _answer_receipt(carried.get('phraseRecovery', report.get('phraseRecovery')),
                                  responses, updated, times)
        if receipt:
            carried['phraseRecovery'] = receipt
    if carried:
        decisions.update(
            beforeRecovery=report['phraseRecovery'], beforeSwitches=report.get('refrainSwitches', [])
        )
    return updated, times, dict(carried, sungReturns=decisions, scoreNotes=len(updated))
