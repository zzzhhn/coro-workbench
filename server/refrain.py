"""Reconcile a foreground/background switch across two sung statements.

The backing stem can corroborate attacks, but never supplies notes. Both
occurrences keep their own mix timing, pitches, articulations and breaths.
"""
from bisect import bisect_left
from collections import defaultdict

import numpy as np

from .lead_recovery import _rows, _rms

VERSION = 'refrain-switch-1'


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
                      *, protected=frozenset()):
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
    for begin, end, partner in sorted(_passages(blocks), key=lambda s: s[0]-s[1]):
        if used.intersection(range(begin, end)):
            continue
        line = [r for k in range(begin, end) for r in blocks[k]['line']]
        line = _keep_articulation(current, line, backing, alt)
        if any(y['start']-x['end'] > beat for x, y in zip(line, line[1:])):
            continue
        result = _splice(current, line)
        if not result or any(r['note']['id'] in protected for r in result[1]):
            continue
        current, displaced = result
        used.update(range(begin, end))
        changes.append(dict(method=VERSION, startSeconds=line[0]['start'], endSeconds=line[-1]['end'],
                            witnessSeconds=blocks[partner]['line'][0]['start'],
                            displaced=[dict(note=r['note'], timing=r['clock']) for r in displaced],
                            events=[dict(noteId=r['note']['id'], midi=r['midi'], startBeat=r['note']['start'],
                                         endBeat=r['stop'], startSeconds=r['start'], endSeconds=r['end'],
                                         sourceIds=r['clock']['sourceIds']) for r in line]))
    return [r['note'] for r in current], [r['clock'] for r in current], changes
