"""Acoustic evidence for soft repeated syllables and breathy register attacks.

The written grid proposes a place to look. It never supplies a missing pitch
or a missing syllable. Work only within existing recorded, unedited attacks.
"""

from __future__ import annotations

from collections import defaultdict
import sys
from types import SimpleNamespace

import numpy as np

from . import config, game
from .game_align import chunk_windows
from .storage import atomic_json, read_json


def measure_boundary(directory, digest, check):
    """Measure consonants on this job's vocal stem. Never consume text or saved evaluation files."""
    if not digest or not game.runtime_health()['lyricsReady']:
        return None, 'optional-model-absent'
    dest = directory / 'game' / 'phrasing'
    try:
        windows = chunk_windows(read_json(directory / 'game' / 'raw.json'))
        if not windows:
            return None, 'no-vocal-windows'
        dest.mkdir(parents=True, exist_ok=True)
        atomic_json(dest / 'windows.json', windows)
        result = dest / 'edges.npz'
        model = config.MODELS_DIR / 'sofa-mandarin/pretrained_mandarin_singing/v1.0.0_mandarin_singing.ckpt'
        check()
        game.run_helper(
            [
                sys.executable,
                '-m',
                'server.lyrics_alignment',
                '--audio',
                str(directory / 'stem-vocals.wav'),
                '--windows',
                str(dest / 'windows.json'),
                '--model',
                str(model),
                '--output',
                str(result),
            ],
            dest / 'boundary.log',
            SimpleNamespace(check_cancelled=check),
        )
        receipt = read_json(result.with_suffix('.json'))
        if receipt.get('audioSha256') != digest or receipt.get('referenceNotesUsed') is not False:
            return None, 'source-mismatch'
        with np.load(result, allow_pickle=False) as data:
            time, edge = data['time'], data['edge']
        if (
            time.ndim != 1
            or time.shape != edge.shape
            or len(time) < 2
            or not np.isfinite(time).all()
            or not np.isfinite(edge).all()
            or np.any(np.diff(time) <= 0)
        ):
            return None, 'invalid-clock'
        return (time, edge), 'measured'
    except (OSError, ValueError, KeyError, TypeError, EOFError):
        # The shared worker's Cancelled must propagate through this optional path.
        check()
        return None, 'unavailable'


def _split(n, row, pos, edge, onset, tag, pitch=None):
    """Preserve total length on *both* clocks and keep all original event IDs."""
    child = n['id'] + tag
    a = dict(n, duration=pos - n['start'])
    b = dict(n, id=child, start=pos, duration=n['start'] + n['duration'] - pos)
    if pitch is not None:
        b['midi'] = int(pitch)
        a['slurTo'] = child
    first = dict(row, scoreEndSeconds=edge, sourceEndSeconds=onset, releaseEvidence='next-attack')
    tail = dict(row, noteId=child, scoreStartSeconds=edge, sourceStartSeconds=onset, onsetEvidence='spectral')
    return [a, b], [first, tail]


def lift_turns(field, notes, clock, locked, scale, moves):
    """Resolve quick register flicks where both monophonic decoders stay low.

    Require a continuous upward sweep on both contours and an independently
    repeated landing. An isolated jump, a stable octave double, and a single
    high frame are not such a sweep.
    """
    groups = defaultdict(list)
    for i, n in enumerate(notes[1:-1], 1):
        left, right = notes[i - 1], notes[i + 1]
        m = n['midi']
        target = right['midi']
        if (
            any(r['id'] in locked for r in (left, n, right))
            or n['start'] % 0.25
            or not 0.25 <= n['duration'] <= 0.75
            or not 4 <= target - m <= 12
            or abs(m - left['midi']) > 4
            or left['start'] + left['duration'] != n['start']
            or n['start'] + n['duration'] != right['start']
            or right['duration'] < 0.5
        ):
            continue
        j = int(4 * n['start'])
        end = int(4 * right['start'])
        if max(abs(field.core[:2, end] - target)) > 0.65:
            continue
        peaks = []
        for row in field.voiced[:2, j]:
            # A jump across an unvoiced gap might belong to another singer.
            run = []
            for value in row:
                if not value or run and abs(value - run[-1]) > 3.5:
                    if run and max(run) > target + 1:
                        break
                    run = []
                if value:
                    run.append(value)
            if (
                len(run) < 7
                or abs(run[0] - m) > 1.5
                or max(run) - run[0] < 6
                or max(run) < target + 1.5
                or max(run) > target + 6
                or sum(0.35 < b - a <= 3.5 for a, b in zip(run, run[1:])) < 4
            ):
                break
            peaks.append(float(max(run)))
        if len(peaks) == 2 and abs(peaks[0] - peaks[1]) < 1:
            groups[target].append((i, np.mean(peaks)))
    result = list(notes)
    for target, attacks in groups.items():
        for i, peak in attacks:
            peers = [
                f
                for j, f in attacks
                if abs(f - peak) <= 2 and abs(notes[i]['start'] - notes[j]['start']) >= 2
            ]
            if not peers:
                continue
            centre = np.median([peak, *peers])
            pitch = round(float(centre))
            if pitch % 12 not in scale or not 0 < pitch - target <= 6 or abs(peak - pitch) > 1.1:
                continue
            n = notes[i]
            result[i] = dict(n, midi=pitch)
            moves.append(
                dict(
                    kind='register-flick',
                    notes=[n],
                    times=[clock[i]],
                    after=result[i],
                    sweepMax=round(float(peak), 2),
                    independentReturns=len(peers),
                )
            )
    return result


def recover(field, notes, clock, locked, moves, curve):
    """Look inside a merged pickup. Differentiate the note change from a
    consonant later in the same vowel, without absorbing a guard or rest."""
    if curve is None:
        return notes, clock
    times, strength = curve
    groups = defaultdict(list)
    found = {}
    for i, (n, row) in enumerate(zip(notes, clock, strict=True)):
        t, u = row['sourceStartSeconds'], row['sourceEndSeconds']
        size = n['duration']
        if (
            not i
            or i + 1 == len(notes)
            or n['id'] in locked
            or n['start'] % 0.125
            or len(row.get('sourceIds', [])) != 2
            or n.get('vocalDelivery')
            or size < 0.5
            or row.get('onsetEvidence') == 'spectral'
        ):
            continue
        original = [e for e in field.events[0] if t - 0.02 <= e['start'] < u - 0.025]
        if len(original) != 2:
            continue
        a, b = original
        if (
            abs(a['start'] - t) > 0.025
            or abs(b['end'] - u) > 0.025
            or abs(a['end'] - b['start']) > 0.02
            or b['midi'] != n['midi']
        ):
            continue
        j = round(n['start'] * 4)
        same = a['midi'] == b['midi']
        minimum = 0.125
        inside = (
            same
            and size >= 0.5
            and b['start'] - t >= 0.115
            and u - b['start'] > 0.11
            and any(abs(e['start'] - b['start']) < 0.045 and e['midi'] == b['midi'] for e in field.events[1])
            and bool(size % 0.25)
            and bool(n['start'] % 0.25)
        )
        # A single long pitch in one decode, a step up to that same
        # pitch in the other: only a separate edge in both spectrograms
        # distinguishes a new syllable from a portamento.
        opening = (
            size >= 1
            and not same
            and 0.10 <= b['start'] - t <= 0.22
            and u - b['start'] > 0.50
            and 0 < b['midi'] - a['midi'] <= 2
            and n['start'] % 0.25 == 0
            and any(
                abs(e['start'] - t) < 0.04 and e['end'] >= u - 0.04 and e['midi'] == b['midi']
                for e in field.events[1]
            )
        )
        if j + 1 >= len(field.t):
            continue
        if opening:
            k = j + 1
            if (
                min(field.novel[:2, k]) >= 9
                and max(abs(field.core[:2, k] - n['midi'])) <= 0.40
                and min(field.activity[:2, k]) >= 2
                and abs(b['start'] - field.t[k]) < field.step * 0.5
            ):
                mask = (abs(times - field.t[k] - field.shift) < 0.45 * field.step) & (
                    times > b['start'] + 0.05
                )
                if mask.any() and max(strength[mask]) >= 0.025:
                    found[i] = (1, float(np.mean(field.peak[:2, k])), float(max(strength[mask])))
            continue
        if inside:
            offset = round((b['start'] - field.t[j] - field.shift) / field.step)
            if (
                not n['start'] < (j + offset) / 4 < n['start'] + size
                or j + offset >= len(field.t)
                or abs(field.t[j + offset] - b['start']) > 0.12
            ):
                continue
            minimum = 0.105
        elif same:
            # The first word after an audible breath can be joined to
            # another at the same pitch despite two separate voices of
            # evidence. Require two measured attacks, not just a swelling.
            if (
                t - clock[i - 1]['sourceEndSeconds'] < 0.25
                or size % 0.5
                or not any(
                    abs(e['start'] - b['start']) <= 0.04 and e['midi'] == b['midi'] for e in field.events[1]
                )
            ):
                continue
            offset = round(size * 2)
            if j + offset >= len(field.t) or abs(field.t[j + offset] - b['start']) > field.step + 0.02:
                continue
        else:
            # A scooped entrance can mask the next consonant in the
            # sustained high note. Look on a lower subdivision only after
            # the original rise and before the held vowel has faded.
            if (
                not 0 < b['midi'] - a['midi'] <= 3
                or size < 1
                or not 0.09 <= b['start'] - t <= 0.25
                or not any(
                    abs(e['start'] - b['start']) < 0.045 and e['midi'] == b['midi'] for e in field.events[1]
                )
            ):
                continue
            offset = 2
            minimum = 0.24
        if j + offset >= len(field.t) or not n['start'] < (j + offset) / 4 < n['start'] + size:
            continue
        edge = float(field.t[j + offset])
        if (
            not t < edge < u - 0.09
            or not (abs(field.voiced[:2, j + offset if inside else j + offset - 1] - b['midi']) < 0.8).any()
        ):
            continue
        window = (
            (abs(times - edge - field.shift) <= 0.42 * field.step)
            & (times > t + minimum)
            & (times < u - minimum)
        )
        if not same:
            window &= times > b['start'] + 0.10
        if not np.any(window):
            continue
        peak = np.argmax(np.where(window, strength, 0))
        if strength[peak] < (0.06 if inside else 0.038 if same else 0.05):
            continue
        onset = float(times[peak])
        if same:
            if abs(onset - b['start']) <= field.step:
                found[i] = (offset, onset, float(strength[peak]))
        else:
            groups[(a['midi'], b['midi'])].append((i, offset, onset, float(strength[peak])))
    for matches in groups.values():
        if len(matches) >= 2:
            for i, *data in matches:
                found[i] = data
    out, rows = [], []
    for i, (n, row) in enumerate(zip(notes, clock, strict=True)):
        if i not in found:
            out.append(n)
            rows.append(row)
            continue
        offset, onset, score = found[i]
        pos = (round(n['start'] * 4) + offset) / 4
        edge = float(field.t[round(pos * 4)])
        if (
            not row['sourceStartSeconds'] + 0.085 < onset < row['sourceEndSeconds'] - 0.085
            or not n['start'] < pos < n['start'] + n['duration']
        ):
            out.append(n)
            rows.append(row)
            continue
        children, times = _split(n, row, pos, edge, onset, '-vowel')
        first, tail = children
        out.extend(children)
        rows.extend(times)
        moves.append(
            dict(
                kind='vowel-boundary',
                notes=[n],
                times=[row],
                first=first,
                after=tail,
                sourceSeconds=round(onset, 4),
                edge=round(score, 4),
            )
        )
    return out, rows


def held_landings(field, notes, clock, locked, moves):
    """Keep a melodic step on one vowel only with two sustained plateaux.
    A brief scoop, first partial, or vibrato peak does not qualify.
    """
    out, rows = [], []
    for i, (n, row) in enumerate(zip(notes, clock, strict=True)):
        out.append(n)
        rows.append(row)
        j = round(4 * n['start'])
        if (
            n['id'] in locked
            or n['start'] % 0.25
            or n['duration'] < 1
            or row.get('onsetEvidence') == 'spectral'
            or len(row['sourceIds']) > 1
            or n.get('vocalDelivery')
            or n.get('slurTo')
        ):
            continue
        m = n['midi']
        end = int(4 * (n['start'] + n['duration']))
        if end > len(field.t):
            continue
        for k in range(j + 2, end - 1):
            fl = field.voiced[:2, k - 2 : k].reshape(2, -1)
            fr = field.voiced[:2, k : k + 2].reshape(2, -1)
            if max(abs(np.median(fl, axis=1) - m)) > 0.35 or min((abs(fl - m) < 0.55).mean(axis=1)) < 0.70:
                continue
            target = round(float(np.median(fr)))
            if (
                not 1 <= abs(m - target) <= 3
                or max(abs(np.median(fr, axis=1) - target)) > 0.30
                or min((abs(fr - target) < 0.55).mean(axis=1)) < 0.78
                or max(abs(field.core[:2, k : k + 2].ravel() - target)) > 0.45
                or min(field.activity[:2, k]) < 4
                or not 0 < target < 128
            ):
                continue
            at = float(field.t[k])
            onset = float(np.mean(field.peak[:2, k]))
            if not row['sourceStartSeconds'] + 0.23 < onset < row['sourceEndSeconds'] - 0.24:
                continue
            pos = k / 4
            children, times = _split(n, row, pos, at, onset, '-landing', target)
            a, b = children
            out[-1:] = children
            rows[-1:] = times
            moves.append(dict(kind='step', notes=[n], times=[row], after=b, first=a))
            break
    return out, rows


def connect(field, notes, clock, locked, moves, one_vowel):
    """Connect a passing unison in a continuously ascending or descending vowel."""
    out, rows = [], []
    for i, (n, y) in enumerate(zip(notes, clock, strict=True)):
        out.append(n)
        rows.append(y)
        if not 2 <= i < len(notes) - 1 or len(out) < 3:
            continue
        a, h, n = out[-3:]
        b = notes[i + 1]
        x = rows[-2]
        if (
            any(q['id'] in locked for q in (a, h, n, b))
            or any(q.get('onsetEvidence') == 'spectral' for q in (x, y))
            or n['duration'] != 0.25
            or h['duration'] != 0.25
            or h['start'] % 0.25
            or h['midi'] != n['midi']
            or h['start'] + h['duration'] != n['start']
            or b['start'] != n['start'] + n['duration']
            or a['start'] + a['duration'] != h['start']
            or not 0 < abs(h['midi'] - a['midi']) <= 2
            or not 0 < abs(b['midi'] - n['midi']) <= 2
            or (h['midi'] - a['midi']) * (b['midi'] - n['midi']) < 0
        ):
            continue
        j = round(4 * n['start'])
        if (
            np.min((field.voiced[:2, j - 1 : j + 1] > 0).mean(axis=2)) < 0.95
            or np.max(field.novel[:2, j]) >= 6
            or np.max(field.activity[:2, j]) >= 5
            or not one_vowel(field, x, y)
        ):
            continue
        merged = dict(h, duration=0.5)
        out[-2:] = [merged]
        joined = dict(
            x,
            sourceEndSeconds=y['sourceEndSeconds'],
            scoreEndSeconds=y['scoreEndSeconds'],
            sourceIds=list(dict.fromkeys(x['sourceIds'] + y['sourceIds'])),
        )
        if 'releaseEvidence' in y:
            joined['releaseEvidence'] = y['releaseEvidence']
        else:
            joined.pop('releaseEvidence', None)
        rows[-2:] = [joined]
        moves.append(dict(kind='connect', notes=[h, n], times=[x, y], after=merged))
    return out, rows
