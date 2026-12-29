"""A separated chorus may own the whole answer while the lead is silent.
Only infer an attack where this take contains it. Repeated figures suggest
where to inspect the backing microphones, never a note to paste.
"""

from collections import defaultdict
import numpy as np
from scipy.fft import rfft
import soundfile as sf


def _patterns(field):
    # A new entry after a breath. Ignore the length of the release: a held
    # last vowel may be a single note here and a tail of slides elsewhere.
    groups = defaultdict(list)
    rows = field.events[2]
    for i, e in enumerate(rows):
        if i and e['start'] - rows[i - 1]['end'] < 0.25:
            continue
        a = round((e['start'] - field.t[0] - field.shift) / field.step)
        if a < 1:
            continue
        s = []
        dur = []
        for k, r in enumerate(rows[i : i + 8], i):
            j = round((r['start'] - field.t[0] - field.shift) / field.step)
            if (
                j >= len(field.t)
                or abs(field.t[j] + field.shift - r['start']) > 0.45 * field.step
                or not 40 <= r['midi'] <= 88
                or r['end'] - r['start'] < 0.11
                or (s and (j <= s[-1] or r['start'] - rows[k - 1]['end'] > 0.095))
            ):
                break
            s.append(j)
            dur.append(k)
            if len(s) >= 3 and s[-1] - s[0] >= 4:
                groups[tuple(t - a for t in s)].append((s.copy(), dur.copy()))
    used = set()
    for pat, group in sorted(groups.items(), key=lambda kv: (-len(kv[1]), -len(kv[0]))):
        # Don't let a repeated rhythm alone decide what is being sung.
        if len(group) < 3:
            continue
        for slots, ix in group:
            if slots[0] in used:
                continue

            def close(other):
                return abs(slots[0] - other[0][0]) >= len(pat) * 2 and sum(
                    abs(rows[t]['midi'] - rows[g]['midi']) in (0, 12) for t, g in zip(ix, other[1])
                ) >= max(1, len(ix) - 2)

            peers = [q for q in group if close(q)]
            if len(peers) >= 2:
                used.add(slots[0])
                yield slots, ix, peers


def _series(reader, start, stop, pitches):
    # Distinguish strong isolated pitches from accidental partials.
    rate = reader.samplerate
    if not 12000 <= rate <= 96000:
        return {}
    if start < 0 or stop * rate >= reader.frames or not np.isfinite(start + stop) or stop - start < 0.12:
        return {}
    length = round(0.095 * rate)
    reader.seek(round(start * rate))
    y = reader.read(round((stop - start) * rate), always_2d=True, dtype='float32')
    if len(y) < length or not np.isfinite(y).all():
        return {}
    mid = y.mean(axis=1)
    views = np.lib.stride_tricks.sliding_window_view(mid, length)[:: round(0.02 * rate)]
    fft = 1 << (2 * length - 1).bit_length()
    raw = abs(rfft(views * np.hanning(length).astype('f'), fft, workers=1))
    top = np.max(raw[:, int(110 * fft / rate) : int(3600 * fft / rate)], axis=1)
    hz = 440 * 2 ** ((np.array(pitches)[:, None] - 69 + np.arange(-0.4, 0.41, 0.2)) / 12)
    ix = np.rint(hz[:, :, None] * np.arange(1, 7) * fft / rate).astype(int).clip(0, fft // 2)
    p = raw[:, ix] / np.maximum(top[:, None, None, None], 1e-8)
    gain = np.sqrt(np.maximum(p - 0.025, 0))
    strong = gain @ np.array([1, 0.85, 0.74, 0.7, 0.55, 0.5])
    strong *= np.minimum(1, 5 * np.maximum(p[:, :, :, 0], p[:, :, :, 2]))
    strong *= ((p > 0.08).sum(axis=3) >= 2) & (top[:, None, None] > 0.00015 * length)
    return dict(zip(pitches, np.quantile(strong.max(axis=2), 0.6, axis=0)))


def _sung_shape(field, peers):
    # Find a phrase where two complete readings in the lead separation
    # agree at every backed syllable, and the ensemble also has that tune.
    witnesses = defaultdict(list)
    for slots, _ in peers:
        fg = field.raw[1, slots]
        mix = field.raw[0, slots]
        if (
            min(fg) < 40
            or max(fg) > 88
            or max(abs(mix - fg)) > 0.8
            or not all(abs(field.core[1, s] - m) < 0.95 for s, m in zip(slots, fg))
        ):
            continue
        key = tuple(map(int, np.rint(fg)))
        if max(np.abs(np.diff(key))) <= 7:
            witnesses[key].append(slots[0])
    votes = [(t, w) for t, w in witnesses.items() if len(w) >= 2]
    return votes[0] if len(votes) == 1 else (None, None)


def _vocal_evidence(field, slots, ix, shape, vocals, backing):
    result = []
    for j, k, m in zip(slots, ix, shape):
        e = field.events[2][k]
        a, b = e['start'], e['end']
        if not 0.12 <= b - a <= 2.5 or abs(e['midi'] - m) > 12:
            return
        tones = sorted({m - 1, m, m + 1, e['midi']})
        power = []
        for reader in (vocals, backing):
            score = _series(reader, a, b, tones)
            if not score or score[m] < 1.25 or score[m] < 0.61 * max(score.values()):
                return
            power.append(round(float(score[m]), 3))
        result.append(dict(start=a, end=b, midi=m, source='backing-' + str(k), strength=power))
    return result


def _exposed(field, notes, clock, locked, vocals, backing):
    """A whole answer can fall into the backing stem, with no lead left.

    Require an internal rest, a measured breath, and the same connected
    figure in both raw decodes, right up to the next singer's entrance.
    No borrowing pitches from other instances of the phrase.
    """
    mixed, lead, replies = field.events
    for i, (left, right) in enumerate(zip(notes, notes[1:])):
        if left['id'] in locked or right['id'] in locked:
            continue
        a, b = clock[i]['sourceEndSeconds'], clock[i + 1]['sourceStartSeconds']
        if b - a < 2 * field.step * 4 or any(a + .06 < e['end'] and e['start'] < b - .06 for e in lead):
            continue
        pairs = [(k, e) for k, e in enumerate(replies) if a + .25 <= e['start'] < b - .06]
        if len(pairs) < 3 or abs(pairs[-1][1]['end'] - b) > .08:
            continue
        ix, events = zip(*pairs)
        shape = [e['midi'] for e in events]
        slots = [round((e['start'] - field.t[0] - field.shift) / field.step) for e in events]
        if (min(shape) < 40 or max(shape) > 88 or len(set(shape)) < 3
                or max(abs(np.diff(shape))) > 5 or min(np.diff(slots)) < 1
                or not 0 <= slots[0] < slots[-1] < len(field.t)
                or any(abs(e['start'] - field.t[j] - field.shift) > .35 * field.step
                       for j, e in zip(slots, events))
                or any(abs(u['end'] - v['start']) > .05 for u, v in zip(events, events[1:]))):
            continue
        raw = [(k, e) for k, e in enumerate(mixed) if events[0]['start'] - .06 <= e['start'] < b - .06]
        if len(raw) != len(events) or any(
            m['midi'] != e['midi'] or abs(m['start'] - e['start']) > .04 or abs(m['end'] - e['end']) > .08
            for (_, m), e in zip(raw, events)
        ):
            continue
        evidence = _vocal_evidence(field, slots, ix, shape, vocals, backing)
        if evidence:
            for row, (k, _) in zip(evidence, raw):
                row['mixed'] = f'game-{k}'
            yield slots, evidence


def _restore(field, notes, clock, slots, events, locked, *, exposed=False):
    # Only rejoin the answer where the previous singer has released. Never replace
    # an overlapping solo with the refrain.
    last = slots[-1]
    stop = min(len(field.t) - 1, round((events[-1]['end'] - field.shift - field.t[0]) / field.step))
    if stop <= last:
        return
    start = slots[0]
    a, b = field.t[start], field.t[stop]
    onset = events[0]['start']
    ix = [i for i, n in enumerate(notes) if n['start'] * 4 >= start - 1 and n['start'] * 4 < stop]
    if (exposed and ix) or (not exposed and not ix):
        return
    begin = ix[0] if ix else next((i for i, n in enumerate(notes) if n['start'] * 4 >= stop), len(notes))
    finish = begin + len(ix)
    if exposed and not 0 < begin < len(notes):
        return
    subset = notes[begin:finish]
    rows = clock[begin:finish]
    if any(n['id'] in locked for n in subset) or len(ix) > len(slots) + 1:
        return
    # There may be a pickup at the end of the preceding line.
    pickup = not exposed and subset[0]['start'] * 4 < start
    offset = 1 if pickup else 0
    held = pickup and subset[0]['start'] + subset[0]['duration'] > start / 4
    if held:
        # The solo's last pitched vowel may cover only the first chord.
        # Keep the whole vowel on the solo and rejoin on the next word.
        if (
            subset[0]['midi'] != events[0]['midi']
            or abs(rows[0]['sourceEndSeconds'] - events[1]['start']) > 0.09
        ):
            return
        slots = slots[1:]
        events = events[1:]
        start = slots[0]
        a = field.t[start]
        onset = events[0]['start']
    if (
        (not exposed and len(ix) - offset < len(slots) - 1)
        or len(ix) - offset > len(slots)
        or any(max(0, min(e['end'], b) - max(a, e['start'])) > 0.105 for e in field.events[1])
    ):
        return
    if begin and (
        notes[begin - 1]['start'] + notes[begin - 1]['duration'] > start / 4
        or clock[begin - 1]['sourceEndSeconds'] > onset + 0.001
    ):
        return
    paired = {}
    for n, y in zip(subset[offset:], rows[offset:]):
        nearest = min(slots, key=lambda j: abs(field.t[j] - y['sourceStartSeconds']))
        if abs(field.t[nearest] - y['sourceStartSeconds']) > field.step or nearest in paired:
            return
        paired[nearest] = (n, y)
    if len(paired) == len(slots):
        # Do not replace a coherent alternative harmony just to make
        # the tune repeat. A register jump into a different lane counts.
        line = [paired[s][0]['midi'] for s in slots]
        if max(np.abs(np.diff(line))) <= 7 or all(a == b['midi'] for a, b in zip(line, events)):
            return
    out, cl = [], []
    if pickup:
        n = subset[0]
        y = rows[0]
        if (
            onset - y['sourceStartSeconds'] < 0.08
            or n['start'] + n['duration'] < start / 4
            or (not held and n['midi'] != events[0]['midi'])
        ):
            return
        # No new onset without a measured separation from this pickup.
        if start not in paired:
            return
        out.append(dict(n, duration=start / 4 - n['start']))
        cl.append(dict(y, scoreEndSeconds=float(a)))
    for j, (s, e) in enumerate(zip(slots, events)):
        end = slots[j + 1] if j + 1 < len(slots) else stop
        if finish < len(notes) and end > notes[finish]['start'] * 4:
            return
        next_t = (
            events[j + 1]['start']
            if j + 1 < len(slots)
            else clock[finish]['sourceStartSeconds']
            if finish < len(notes)
            else np.inf
        )
        if s in paired:
            n, y = paired[s]
            first = y['sourceStartSeconds']
            n = dict(n, start=s / 4, duration=(end - s) / 4, midi=e['midi'])
            y = dict(y, sourceIds=list(dict.fromkeys([*y['sourceIds'], e['source']])))
        else:
            base = dict(origin='transcribed', velocity=notes[begin].get('velocity', .7)) if exposed else subset[0]
            n = dict(base, id=e['source'] + '-return', midi=e['midi'], start=s / 4, duration=(end - s) / 4)
            first = e['start']
            y = dict(
                noteId=n['id'],
                wordId=None,
                sourceIds=[e['mixed'], e['source']] if exposed else [e['source']],
                vocalPhaseCorrectionSeconds=field.shift,
                consonantGapCandidate=False,
                fallback=False,
                onsetEvidence='decoder',
            )
        release = min(e['end'], next_t)
        if cl and cl[-1]['sourceEndSeconds'] > first:
            cl[-1] = dict(cl[-1], sourceEndSeconds=first, releaseEvidence='next-attack')
        if release - first < 0.06:
            return
        y = dict(
            y,
            scoreStartSeconds=float(field.t[s]),
            scoreEndSeconds=float(field.t[end]),
            sourceStartSeconds=first,
            sourceEndSeconds=release,
            releaseEvidence='decoder' if release == e['end'] else 'next-attack',
        )
        out.append(n)
        cl.append(y)
    return (
        notes[:begin] + out + notes[finish:],
        clock[:begin] + cl + clock[finish:],
        dict(before=subset, oldTimes=rows, after=out, observations=events),
    )


def resolve(directory, field, notes, clock, check):
    from .sung_phrasing import _linked, _plain_take

    if not _plain_take(field, notes, clock):
        return notes, clock, []
    locked = _linked(notes) | {n['id'] for n in notes if n.get('vocalDelivery')}
    moves = []
    with (
        sf.SoundFile(directory / 'stem-vocals.wav') as vocals,
        sf.SoundFile(directory / 'stem-backing.wav') as backing,
    ):
        for slots, ix, peers in _patterns(field):
            check()
            shape, witnesses = _sung_shape(field, peers)
            if not shape:
                continue
            evidence = _vocal_evidence(field, slots, ix, shape, vocals, backing)
            if not evidence:
                continue
            result = _restore(field, notes, clock, slots, evidence, locked)
            if not result or not _plain_take(field, *result[:2]):
                continue
            notes, clock, proof = result
            locked.update(n['id'] for n in proof['after'])
            moves.append(dict(proof, returns=[float(field.t[x]) for x in witnesses]))
        for slots, evidence in _exposed(field, notes, clock, locked, vocals, backing):
            check()
            result = _restore(field, notes, clock, slots, evidence, locked, exposed=True)
            if result and _plain_take(field, *result[:2]):
                notes, clock, proof = result
                moves.append(dict(proof, returns=[], kind='exposed-answer'))
    return notes, clock, moves
