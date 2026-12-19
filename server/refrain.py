"""Reconcile a foreground/background switch across two sung statements.

The backing stem can corroborate attacks, but never supplies notes. Each
occurrence uses its own mix pitch, timing, articulation and breaths.
"""
from bisect import bisect_left
from collections import defaultdict

import numpy as np

from .lead_recovery import _rows, _rms
from .backing_spectrum import BASE, TOP, pitch_at, sustained_100hz

VERSION = 'refrain-switch-1'
OVERLAP_VERSION = 'overlapping-refrain-1'


def _matches(rows, events, tolerance):
    """One ordered attack per match. A long harmony is not many attacks."""
    by_pitch = defaultdict(list)
    for event in events:
        by_pitch[event['midi']].append(event['start'])
    hits = set()
    for i, row in enumerate(rows):
        attacks = by_pitch[row['midi']]
        pos = bisect_left(attacks, row['start'] - tolerance)
        if pos < len(attacks) and attacks[pos] <= row['start'] + tolerance:
            hits.add(i)
            attacks.pop(pos)
    return hits


def _blocks(rows, isolated, backing, contour, lead, vocal, recording, beat):
    t, f, act = (contour[k] for k in ('time', 'f0', 'activation'))
    if (len(t) < 8 or t.shape != f.shape or t.shape != act.shape or np.any(np.diff(t) <= 0)
            or min(len(lead)/100, len(vocal)/100, len(recording)/100, t[-1])+.08 < rows[-1]['end']
            or any(not np.all(np.isfinite(x)) for x in (lead, vocal, recording, t, f, act))):
        return {}
    pitch = np.where((f > 55) & (act >= .5), 69 + 12*np.log2(np.maximum(f, 1)/440), np.nan)
    fore = _matches(rows, [r for r in isolated if r['note'].get('vocalDelivery') != 'spoken'], .065)
    other = _matches(rows, backing, .065)
    bars = defaultdict(list)
    for i, row in enumerate(rows):
        bars[int(row['note']['start']//4)].append(i)
    blocks = {}
    for bar, indices in bars.items():
        line = [rows[i] for i in indices]
        if any(r['note'].get('vocalDelivery') == 'spoken' for r in line):
            continue
        a, b = line[0]['start'], line[-1]['end']
        level = _rms(vocal, a, b)
        if level < 1e-4 or level < .30*_rms(recording, a, b):
            continue
        fit = total = 0
        for r in line:
            lo, hi = np.searchsorted(t, (r['start'], r['end']))
            fit += np.count_nonzero(np.abs(pitch[lo:hi] - r['midi']) <= .8)
            total += hi-lo
        if total < 50*beat or fit < .30*total:
            continue
        blocks[bar] = dict(line=line, fg=fore.intersection(indices), bg=other.intersection(indices),
                           first=indices[0], ratio=_rms(lead, a, b)/level, fit=float(fit/total))
    return blocks


def _overlap(left, right):
    """Compare rhythmic cells at the same phase, allowing one attack per match."""
    available = list(enumerate(right['line']))
    hits = []
    for i, a in enumerate(left['line'], left['first']):
        for k, (j, b) in enumerate(available):
            if a['midi'] == b['midi'] and abs(a['note']['start'] % 4 - b['note']['start'] % 4) <= .20:
                hits.append((i, right['first']+j, a['midi']))
                available.pop(k)
                break
    return hits


def _dominant(block):
    return block['ratio'] <= .5 and len(block['bg']) >= .5*len(block['line'])


def _after_hold(blocks, a, b):
    """Match the next phrase when a sustain spans the following downbeat.

    A held bar is not a rest or a fresh attack. Leave it alone, require
    two more bars of evidence and do not bridge an unrelated response.
    """
    tails = [blocks[k-1]['line'][-1] for k in (a, b)]
    if tails[0]['midi'] != tails[1]['midi']:
        return []
    for k, tail in zip((a, b), tails):
        # A filtered block (e.g. a spoken response) is not an empty bar.
        prev = blocks[k-1]
        if k not in blocks and (k+1 not in blocks or
                                blocks[k+1]['first'] != prev['first']+len(prev['line'])):
            return []
        sustain = [tail, *blocks.get(k, {}).get('line', [])]
        if (any(r['midi'] != tail['midi'] for r in sustain)
                or any(right['start']-left['end'] > .075 for left, right in zip(sustain, sustain[1:]))
                or sustain[-1]['stop'] < 4*k+2 or sustain[-1]['stop']-tail['note']['start'] < 3):
            return []
    pitches = []
    for t in (1, 2):
        left, right = blocks.get(a+t), blocks.get(b+t)
        if not left or not right or not _dominant(left) or not _dominant(right):
            return []
        pairs = _overlap(left, right)
        if len(pairs)*2 < max(len(left['line']), len(right['line'])):
            return []
        pitches.extend(p for _, _, p in pairs)
    if len(pitches) < 8 or len(set(pitches)) < 3:
        return []
    return [(a+1, a+3, b+1), (b+1, b+3, a+1)]


def _passages(blocks):
    # Find an entry that really changes separation roles between repetitions.
    # Require a shared lead-in so parallel backing ostinatos cannot self-certify.
    spans = []
    for i, first in blocks.items():
        if not _dominant(first) or len(first['bg']) < 4 or i-1 not in blocks:
            continue
        for j, other in blocks.items():
            if (abs(j-i) < 8 or j-1 not in blocks or len(other['fg']) < 4
                    or other['ratio'] < .50 or len(first['fg']) > len(first['line'])/3):
                continue
            entry = _overlap(first, other)
            anchors = [p for a, b, p in entry if a in first['bg'] and b in other['fg']]
            if len(anchors) < 4 or len(set(anchors)) < 3:
                continue
            before = _overlap(blocks[i-1], blocks[j-1])
            if sum(a in blocks[i-1]['fg'] and b in blocks[j-1]['fg'] for a,b,_ in before) < 3:
                continue
            counts = len(entry)
            bars = 1
            for k in range(1, abs(j-i)):
                left, right = blocks.get(i+k), blocks.get(j+k)
                if not left or not right or any(len(b['bg'])*2 < len(b['line']) for b in (left, right)):
                    break
                # A prominent ad lib can temporarily raise the foreground
                # level in one statement. Test both renditions together.
                if left['ratio']**2 + right['ratio']**2 > .5:
                    break
                repeated = _overlap(left, right)
                if len(repeated) < .5*min(len(left['line']),len(right['line'])):
                    break
                counts += len(repeated)
                bars += 1
            if bars >= 4 and counts >= 12:
                spans.extend([(i, i+bars, j), (j+1, j+bars, i+1)])
                spans.extend(_after_hold(blocks, i+bars, j+bars))
    return spans


def _overlaid(blocks, contour, isolated):
    """A syllabic hook can be heard alone either before or after an ad lib.

    Unlike a distant refrain switch, this needs local recurrence and a
    simultaneously moving *different* line. A repeated single pitch, a
    parallel doubling or a quiet stem alone cannot identify the foreground.
    """
    if not isolated:
        return
    t = contour['time']
    mix, other = (pitch_at(track, t) for track in (contour, isolated))
    step = float(np.median(np.diff(t)))
    if not .004 <= step <= .021:
        return
    for witness, entry in blocks.items():
        if len(entry['fg']) < 4 or len(entry['line']) < 5:
            continue
        for direction in (-1, 1):
            clear = blocks.get(witness-direction)
            if not clear or len(clear['fg']) < 3 or clear['ratio'] < .55:
                continue
            indices, intervals, simultaneous = [], [], 0
            k = witness+direction
            while k in blocks:
                group = blocks[k]
                line = group['line']
                if (not _dominant(group) or len(group['fg']) > .25*len(line) or len(line) < 5
                        or line[-1]['note']['start']-line[0]['note']['start'] < 2.5):
                    break
                hits = [p for a,b,p in _overlap(group, entry) if a in group['bg'] and b in entry['fg']]
                if len(hits) < max(3, .33*len(line)):
                    break
                indices.append(k)
                active = 0
                for row in line:
                    i, j = np.searchsorted(t, (row['start'],row['end']))
                    delta = other[i:j]-mix[i:j]
                    gap = np.abs(delta)
                    valid = ((np.abs(mix[i:j]-row['midi']) <= .8) & (gap >= 1.5)
                             & (gap < 23) & (np.abs(gap-12) > .8) & (np.abs(gap-19) > .8))
                    if valid.sum()*step >= .05:
                        intervals.append(float(np.median(delta[valid])))
                        active += 1
                simultaneous += active >= 2
                k += direction
            if len(indices) < 3 or simultaneous*2 < len(indices) or np.ptp(np.percentile(intervals,[10,90])) < 1.5:
                continue
            # Require the cell itself, with pitch movement, to recur under
            # the second voice. Matching a pedal at the exposed entry is not enough.
            if any(len(shared) >= 4 and len({p for _,_,p in shared}) >= 2
                   for i, a in enumerate(indices) for b in indices[i+1:]
                   if (shared := _overlap(blocks[a], blocks[b]))):
                yield min(indices), max(indices)+1, witness


def _crossings(line, guides, mixed, isolated, partner, linked):
    """Within an established overlap, a note decoder may follow the ad lib.

    Determine the sung pitch on this vowel from the unsplit vocal contour.
    Require the same pitch and gate in a separate decode, the displaced
    pitch on the other line and two occurrences of the same rhythmic cell.
    A repetition alone must never correct a variation.
    """
    updates = {}
    for r in line:
        n, a, b = r['note'], r['start'], r['end']
        if (n['id'] in linked or n.get('slurTo') or n.get('vocalDelivery') or n.get('sourceTuplet')
                or not .12 <= b-a <= 1.0):
            continue
        matches = [g for g in guides if abs(g['start']-a) <= .05 and abs(g['end']-b) <= .05]
        if len(matches) != 1 or matches[0]['midi'] == r['midi']:
            continue
        times = np.arange(a, b, .01)
        mix = pitch_at(mixed, times)
        voiced = mix[np.isfinite(mix)]
        if not len(voiced):
            continue
        pitch = round(float(np.median(voiced)))
        gap = abs(pitch-r['midi'])
        if (pitch != matches[0]['midi'] or not BASE <= pitch <= TOP
                or gap < 2 or gap >= 23 or gap in (12, 19)):
            continue
        same = {int(s['note']['start']//4) for s in line if s['midi'] == pitch
                and abs(s['note']['start']%4-n['start']%4) <= .20}
        same.discard(int(n['start']//4))
        if len(same) < 2:
            continue
        tune = (np.abs(mix-pitch) <= .7) & (np.abs(pitch_at(partner, times)-pitch) <= .7)
        other = np.abs(pitch_at(isolated, times)-r['midi']) <= .7
        if (tune.sum() >= .7*len(voiced) and sustained_100hz(tune, .06)
                and sustained_100hz(other, .08) and np.any(tune & other)
                and not sustained_100hz(np.abs(mix-r['midi']) <= .7, .06)):
            updates[n['id']] = {**r, 'midi': pitch, 'note': {**n, 'midi': pitch},
                                'beforeCrossingMidi': r['midi']}
    return updates


def _keep_articulation(current, line, backing, isolated):
    """Keep the existing notation of unchanged attacks if their group fits."""
    prior = {r['note']['id']:r for r in current}
    result = list(line)
    start = 0
    group = []
    for i, row in enumerate([*line, None]):
        old = prior.get(row['note']['id']) if row else None
        identical = (old and old['midi'] == row['midi'] and old['start'] == row['start']
                     and old['end'] == row['end'] and old['clock']['sourceIds'] == row['clock']['sourceIds'])
        if identical and group and old['start']-group[-1]['end'] <= .075:
            group.append(old)
            continue
        if group:
            left = line[start-1]['stop'] if start else line[0]['note']['start']
            right = row['note']['start'] if row else line[-1]['stop']
            moved = [(a, b) for a, b in zip(group, line[start:i]) if a['note']['start'] != b['note']['start']]
            if (moved and group[0]['note']['start'] >= left-1e-6 and group[-1]['stop'] <= right+1e-6
                    and all('scoreStartSeconds' in r['clock'] for pair in moved for r in pair)
                    and all(abs(a['clock']['scoreStartSeconds']-a['start']) < abs(b['clock']['scoreStartSeconds']-b['start'])
                            and any(x['midi'] == a['midi'] and abs(x['start']-a['clock']['scoreStartSeconds']) <= .04
                                    for x in backing) for a, b in moved)):
                result[start:i] = group
            group = []
        if identical:
            start = i
            group.append(old)
    # A separately articulated ending in both stems is stronger evidence
    # for its attack than one merged mix event. Keep the entire old event.
    for i, row in enumerate(result):
        for old in current:
            if (old['midi'] != row['midi'] or old['note'].get('vocalDelivery') == 'spoken'
                    or not any(x['note']['id'] == old['note']['id'] and x['midi'] == old['midi']
                               and x['note'].get('vocalDelivery') != 'spoken'
                               and abs(x['start']-old['start']) <= .035 for x in isolated)
                    or not .065 < old['start']-row['start'] < .30 or abs(old['end']-row['end']) > .03
                    or old['note']['start'] < row['note']['start'] or old['stop'] > row['stop']
                    or not any(x['midi'] == old['midi'] and abs(x['start']-old['start']) <= .035
                               for x in backing)):
                continue
            result[i] = old
            break
    return result


def _splice(current, line):
    # Boundary events must be wholly on one side in both clocks. Never crop a
    # held note at the splice just to make two paths fit.
    a, b = line[0], line[-1]
    before, after, displaced = [], [], []
    for row in current:
        if row['end'] <= a['start']+.001 and row['stop'] <= a['note']['start']+1e-6:
            before.append(row)
        elif row['start'] >= b['end']-.001 and row['note']['start'] >= b['stop']-1e-6:
            after.append(row)
        elif (row['start'] < a['start']-.065 or row['end'] > b['end']+.065
              or row['note']['start'] < a['note']['start']-.125 or row['stop'] > b['stop']+.125
              or row['note'].get('vocalDelivery') == 'spoken'):
            return None
        else:
            displaced.append(row)
    if not displaced or displaced == line:
        return None
    combined = before + line + after
    if any(b['start'] < a['end']-.001 or b['note']['start'] < a['stop']-1e-6
           for a, b in zip(combined, combined[1:])):
        return None
    ids = {r['note']['id'] for r in combined}
    if len(ids) != len(combined) or any(r['note'][k] not in ids for r in combined
                                       for k in ('tieTo', 'slurTo') if k in r['note']):
        return None
    return combined, displaced


def reconcile_refrain(mixed, selected, isolated, backing, contour, lead, vocal, recording, beat,
                      *, protected=frozenset(), isolated_contour=None, backing_contour=None):
    """Return the unchanged inputs unless both clocks and both statements agree."""
    unchanged = (*selected, [])
    if not contour or not backing or not 0 < beat <= 3:
        return unchanged
    rows, current, alt = _rows(mixed), _rows(selected), _rows(isolated)
    if (not rows or not current or not alt or any(r['note'].get('tieTo') or r['note'].get('lyric')
                                                 for r in rows+current)):
        return unchanged
    blocks = _blocks(rows, alt, backing, contour, lead, vocal, recording, beat)
    changes = []
    used = set()
    spans = [(VERSION, *s) for s in sorted(_passages(blocks), key=lambda s: s[0]-s[1])]
    spans.extend((OVERLAP_VERSION, *s) for s in _overlaid(blocks, contour, isolated_contour))
    for method, begin, end, partner in spans:
        if used.intersection(range(begin, end)):
            continue
        line = [r for k in range(begin, end) for r in blocks[k]['line']]
        if method == OVERLAP_VERSION:
            # A final pickup from the other register is not part of this
            # hook. Leave the original in place, never trim either sound.
            center = float(np.median([r['midi'] for r in line]))
            while line and abs(line[-1]['midi']-center) > 12:
                line.pop()
            if not line or any(abs(r['midi']-center) > 12 or r['note']['id'] in protected for r in line):
                continue
        else:
            line = _keep_articulation(current, line, backing, alt)
        if any(y['start']-x['end'] > beat for x, y in zip(line, line[1:])):
            continue
        result = _splice(current, line)
        if not result and method == OVERLAP_VERSION:
            # The preceding singer may still be finishing a different word.
            # Wait for a common boundary within the opening beat.
            latest = line[0]['note']['start'] + 1
            while len(line) > 1 and line[1]['note']['start'] <= latest:
                line = line[1:]
                result = _splice(current, line)
                if result:
                    break
        if not result or any(r['note']['id'] in protected for r in result[1]):
            continue
        if method == OVERLAP_VERSION and {r['note']['id'] for r in line} <= {u['note']['id'] for u in result[1]}:
            continue
        current, displaced = result
        if method == OVERLAP_VERSION and backing_contour:
            linked = {r['note'].get('slurTo') for r in rows}
            updates = _crossings(line, backing, contour, isolated_contour, backing_contour, linked)
            if updates:
                current = [updates.get(r['note']['id'], r) for r in current]
                line = [updates.get(r['note']['id'], r) for r in line]
        used.update(range(begin, end))
        changes.append(dict(method=method, startSeconds=line[0]['start'], endSeconds=line[-1]['end'],
                            witnessSeconds=blocks[partner]['line'][0]['start'],
                            displaced=[dict(note=r['note'], timing=r['clock']) for r in displaced],
                            events=[dict(noteId=r['note']['id'], midi=r['midi'], startBeat=r['note']['start'],
                                         endBeat=r['stop'], startSeconds=r['start'], endSeconds=r['end'],
                                         sourceIds=r['clock']['sourceIds'],
                                         **({'beforeCrossingMidi': r['beforeCrossingMidi']}
                                            if 'beforeCrossingMidi' in r else {})) for r in line]))
    return [r['note'] for r in current], [r['clock'] for r in current], changes
