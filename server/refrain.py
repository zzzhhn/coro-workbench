"""Reconcile a foreground/background switch across two sung statements.

The backing stem can corroborate attacks, but never supplies notes. Each
occurrence uses its own mix pitch, timing, articulation and breaths.
"""
from bisect import bisect_left
from collections import defaultdict

import numpy as np

from .lead_recovery import _empty_runs, _rows, _rms
from .backing_spectrum import BASE, TOP, pitch_at, sustained_100hz

VERSION = 'refrain-switch-1'
OVERLAP_VERSION = 'overlapping-refrain-1'
RELAY_VERSION = 'held-vowel-relay-1'
ECHO_VERSION = 'vocal-echo-1'
CALL_VERSION = 'ensemble-call-1'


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


def _splice(current, line, *, allow_gap=False):
    # Boundary events must be wholly on one side in both clocks. Never crop a
    # held note at the splice just to make two paths fit.
    a, b = line[0], line[-1]
    before, after, displaced, answers = [], [], [], []
    for row in current:
        if row['end'] <= a['start']+.001 and row['stop'] <= a['note']['start']+1e-6:
            before.append(row)
        elif row['start'] >= b['end']-.001 and row['note']['start'] >= b['stop']-1e-6:
            after.append(row)
        elif (row['start'] < a['start']-.065 or row['end'] > b['end']+.065
              or row['note']['start'] < a['note']['start']-.125 or row['stop'] > b['stop']+.125
              or row['note'].get('vocalDelivery') == 'spoken'):
            return None
        elif allow_gap and not any(n['start'] < row['end']-.001 and n['end'] > row['start']+.001
                                   for n in line):
            # A local solo attack in a rest is still the soloist's, even
            # when the surrounding refrain has passed into the doubles.
            answers.append(row)
        else:
            displaced.append(row)
    if (not displaced and not allow_gap) or displaced == line:
        return None
    combined = before + (sorted(line + answers, key=lambda r: r['start']) if answers else line) + after
    if any(b['start'] < a['end']-.001 or b['note']['start'] < a['stop']-1e-6
           for a, b in zip(combined, combined[1:])):
        return None
    ids = {r['note']['id'] for r in combined}
    if len(ids) != len(combined) or any(r['note'][k] not in ids for r in combined
                                       for k in ('tieTo', 'slurTo') if k in r['note']):
        return None
    return combined, displaced


def _carried(rows, isolated, backing, contour, solo, partner, lead, vocal, recording, beat):
    """A lead can pass to a stack of doubles at the end of a held vowel.

    In this case neither repeat need survive in the isolated lead. Require
    the same solo approach, an independently decoded moving phrase in both
    returns, and agreement with each local *mixed* performance. The other
    return is a witness, never a source of notes or timing.
    """
    groups = []
    for event in backing:
        if event['end'] - event['start'] < .10:
            continue
        if not groups or event['start'] - groups[-1][-1]['end'] > 2*beat:
            groups.append([])
        groups[-1].append(event)
    groups = [group for group in groups if len(group) >= 8 and group[-1]['end']-group[0]['start'] >= 4*beat]
    if len(groups) < 2:
        return
    # Contour frame rates can differ. Measure all durations on the same
    # 10 ms clock as the envelopes; never extrapolate a clipped branch.
    t = np.arange(len(vocal)) / 100
    mix, foreground, guide = (pitch_at(track, t) for track in (contour, solo, partner))
    starts = [r['start'] for r in rows]
    front = _matches(rows, [x for x in isolated if x['note'].get('vocalDelivery') != 'spoken'], .065)
    phrases = []
    for group in groups:
        a, b = group[0]['start'], group[-1]['end']
        if any(track['time'][0] > a+.015 or track['time'][-1] < b-.015
               for track in (contour, solo, partner)):
            continue
        i, j = bisect_left(starts, a-.065), bisect_left(starts, b-.05)
        line = rows[i:j]
        if (len(line) < 8 or abs(line[0]['start']-a) > .065 or abs(line[-1]['end']-b) > beat/2
                or any(n['note'].get('vocalDelivery') == 'spoken' for n in line)
                or any(y['start']-x['end'] > 2*beat for x, y in zip(line, line[1:]))):
            continue
        level = _rms(vocal, a, b)
        if (level < max(1e-4, .3*_rms(recording, a, b)) or _rms(lead, a, b) > .55*level):
            continue
        # Must come straight off a genuinely foregrounded, sustained pitch.
        # A short pickup or fill may separate the two on one of the returns.
        cue = None
        for k in range(i-1, -1, -1):
            r = rows[k]
            if a-r['end'] > 1.5*beat or r['note'].get('vocalDelivery') == 'spoken':
                break
            if (k in front and r['end']-r['start'] >= 1.5*beat and (r['midi']-line[0]['midi']) % 12 == 0
                    and _rms(lead, r['start'], r['end']) >= max(1e-4, .45*_rms(vocal, r['start'], r['end']))):
                lo, hi = np.searchsorted(t, (r['start'], r['end']))
                if hi > lo and np.mean(np.abs(foreground[lo:hi]-r['midi']) <= .8) >= .5:
                    cue = r
                    break
        if not cue:
            continue
        attacks = _matches(line, group, .065)
        clear = 0
        for k in attacks:
            r = line[k]
            lo, hi = np.searchsorted(t, (r['start'], r['end']))
            # Stacked octaves alternate as the loudest f0. Require some
            # continuous support for the measured class on both contours.
            same = (np.abs((mix[lo:hi]-r['midi']+6) % 12-6) <= .8) & (
                np.abs((guide[lo:hi]-r['midi']+6) % 12-6) <= .8)
            if hi-lo >= 6 and same.mean() >= .35 and sustained_100hz(same, .05):
                clear += 1
        if clear >= .5*len(line):
            phrases.append((line, cue, group, clear/len(line)))

    for line, cue, group, confidence in phrases:
        for other, initial, repeat, support in phrases:
            if group is repeat or cue['midi'] != initial['midi'] or max(confidence, support) < .7:
                continue
            shift = other[0]['start']-line[0]['start']
            separation = round(shift/(4*beat))*4*beat
            if (abs(separation) < 8*beat or abs(shift-separation) > .20*beat
                    or abs(initial['start']-cue['start']-separation) > .25*beat):
                continue
            hits = _matches(group, [dict(start=r['start']-separation, midi=r['midi']) for r in repeat],
                            min(.13, .22*beat))
            if len(hits) >= max(6, .6*max(len(group), len(repeat))) and len({group[h]['midi']%12 for h in hits}) >= 3:
                yield line, other[0]['start'], cue
                break


def _relay_entry(current, line, cue):
    """Preserve a different singer's pickup, never shorten the cue itself."""
    pickup = next((n for n in current if n['start'] < line[0]['start']-.065 < n['end']
                   and n['end'] > line[0]['start']+.001), None)
    if not pickup or (pickup['midi']-cue['midi']) % 12 == 0 or pickup['note'].get('vocalDelivery') == 'spoken':
        return line, _splice(current, line, allow_gap=True)
    # Wait at most through the opening of the first bar. A held counterline
    # across a whole bar is a different musical decision, not a pickup.
    start = line[0]['note']['start']
    for i, row in enumerate(line):
        if row['note']['start'] >= start+4 or len(line)-i < 8:
            break
        if row['start'] < pickup['end']-.001 or row['note']['start'] < pickup['stop']-1e-6:
            continue
        result = _splice(current, line[i:], allow_gap=True)
        if result:
            return line[i:], result
    return line, None


def _echoes(rows, current, isolated, backing, mix, solo, partner, lead, vocal, recording, beat):
    """Two distinct statements of a sung call followed by detached echoes.

    A delay can be present in the mix but almost absent from the centre
    stem. Transcribe only audible repetitions. In particular, do not keep
    counting after a fade and do not turn a sustained pad into a response.
    """
    keys = {r['note']['id'] for r in rows}
    guides = _matches(rows, backing, .065)
    front = _matches(current, isolated, .065)
    if len(guides) < 4 or len(front) < 2:
        return
    answers = []
    ends = [r['end'] for r in current]

    def heard(row, other):
        a, b = row['start'], row['end']
        if any(c['time'][0] > a+.015 or c['time'][-1] < b-.015 for c in (mix, other)):
            return False
        t = np.arange(a, b, .01)
        def agrees(c):
            return abs(pitch_at(c, t) - row['midi']) < .8
        witness = agrees(mix) & agrees(other)
        return witness.mean() >= .45 and sustained_100hz(witness, .06)

    for run in _empty_runs(rows, current, keys, 1.5*beat):
        if len(run) < 2:
            continue
        first = rows[run[0]]
        i = bisect_left(ends, first['start']+.001)-1
        if i < 1 or i not in front or i-1 not in front:
            continue
        cue, approach = current[i], current[i-1]
        gap = first['start']-cue['start']
        if (not .5*beat <= gap <= 1.5*beat or cue['start']-approach['end'] > beat
                or approach['midi'] == cue['midi'] or cue['note'].get('vocalDelivery')
                or approach['note'].get('vocalDelivery') or cue['stop'] >= first['note']['start']
                or _rms(lead, cue['start'], cue['end']) < .5*_rms(vocal, cue['start'], cue['end'])
                or not heard(cue, solo)):
            continue
        echoes = []
        for index in run:
            r = rows[index]
            a, b = r['start'], r['end']
            level = _rms(vocal, a, b)
            if (index not in guides or r['midi'] != cue['midi'] or r['note'].get('slurTo')
                    or not .08 <= b-a <= .8*gap or level < max(1e-4, .1*_rms(recording, a, b))
                    or _rms(lead, a, b) > .25*level or not heard(r, partner)
                    or abs(a-cue['start']-(len(echoes)+1)*gap) > min(.12, .18*gap)):
                break
            echoes.append(r)
        if len(echoes) >= 2:
            answers.append((cue, approach, gap, echoes))
    for cue, approach, gap, line in answers:
        for other, initial, step, _ in answers:
            distance = abs(other['start']-cue['start'])/beat
            if (distance >= 4 and abs(distance-4*round(distance/4)) < .2 and abs(gap-step) < .15*beat
                    and cue['midi'] == other['midi'] and approach['midi'] == initial['midi']):
                yield line, other['start'], cue, approach
                break


def _ensemble_calls(rows, current, backing, cues, mix, partner, lead, vocal, recording, beat):
    """Look before each answered call for an exposed group statement.

    Both decoders must hear its own notes. Require the same entrance and
    landing relative to another call, and an earlier solo rendition. A
    different passing note or chord voicing remains local to the group.
    """
    guides = _matches(rows, backing, .065)
    keys = {r['note']['id'] for r in rows}
    entries = []
    for run in _empty_runs(rows, current, keys, .35*beat):
        if not 2 <= len(run) <= 6 or not guides.issuperset(run):
            continue
        line = [rows[i] for i in run]
        head, tail = line[0], line[-1]
        cue = next((c for c in cues if 0 <= c['start'] - tail['end'] <= beat), None)
        if not cue or not beat <= tail['end'] - head['start'] <= 4*beat:
            continue
        if len({r['midi'] for r in line}) < 2 or any(r['note'].get('slurTo') or
                _rms(lead, r['start'], r['end']) > .2 * _rms(vocal, r['start'], r['end']) or
                _rms(vocal, r['start'], r['end']) < max(1e-4, .15 * _rms(recording, r['start'], r['end']))
                for r in line):
            continue
        times = np.arange(tail['start'], tail['end'], .01)
        def on_key(c):
            return abs((pitch_at(c, times)-tail['midi']+6)%12-6) < .65
        if sustained_100hz(on_key(mix) & on_key(partner), .13):
            entries.append((line, cue))
    for line, cue in entries:
        for other, answer in entries:
            if other is line or other[-1]['midi'] != line[-1]['midi']:
                continue
            offset = cue['start'] - answer['start']
            if any(abs(line[i]['start'] - other[i]['start'] - offset) > .18*beat for i in (0, -1)):
                continue
            example = max((line, other), key=len)
            if len(example) >= 3 and any(all(
                    not n['note'].get('vocalDelivery') and n['midi'] == r['midi'] and
                    abs(n['note']['start'] - start['note']['start'] - r['note']['start'] + example[0]['note']['start']) < .125
                    for n, r in zip(current[i:i+len(example)], example))
                    for i, start in enumerate(current) if start['start'] < min(line[0]['start'],other[0]['start'])-4*beat
                    and i+len(example) <= len(current)):
                yield line, other[0]['start'], cue
                break


def _receipt(method, line, witness, displaced):
    return dict(method=method, startSeconds=line[0]['start'], endSeconds=line[-1]['end'],
                witnessSeconds=witness,
                displaced=[dict(note=r['note'], timing=r['clock']) for r in displaced],
                events=[dict(noteId=r['note']['id'], midi=r['midi'], startBeat=r['note']['start'],
                             endBeat=r['stop'], startSeconds=r['start'], endSeconds=r['end'],
                             sourceIds=r['clock']['sourceIds'],
                             **({'beforeCrossingMidi': r['beforeCrossingMidi']}
                                if 'beforeCrossingMidi' in r else {})) for r in line])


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
        changes.append(_receipt(method, line, blocks[partner]['line'][0]['start'], displaced))
    if blocks and backing_contour and isolated_contour:
        for line, witness, cue in _carried(rows, alt, backing, contour, isolated_contour, backing_contour,
                                           lead, vocal, recording, beat):
            if any(r['note']['id'] in protected or int(r['note']['start']//4) in used for r in line):
                continue
            line, result = _relay_entry(current, line, cue)
            if not result or any(r['note']['id'] in protected for r in result[1]):
                continue
            current, displaced = result
            used.update(int(r['note']['start']//4) for r in line)
            changes.append(_receipt(RELAY_VERSION, line, witness, displaced) | {'cueSeconds': cue['start']})
        cues = []
        for line, witness, cue, approach in _echoes(rows, current, alt, backing, contour, isolated_contour,
                                           backing_contour, lead, vocal, recording, beat):
            result = _splice(current, line, allow_gap=True)
            if result and not result[1] and all(r['note']['id'] not in protected for r in line):
                current = result[0]
                changes.append(_receipt(ECHO_VERSION, line, witness, []) | {'cueSeconds': cue['start']})
                cues.append(approach)
        if len(cues) >= 2:
            for line, witness, cue in _ensemble_calls(rows, current, backing, cues, contour, backing_contour,
                                                       lead, vocal, recording, beat):
                result = _splice(current, line, allow_gap=True)
                if result and not result[1] and all(r['note']['id'] not in protected for r in line):
                    current = result[0]
                    changes.append(_receipt(CALL_VERSION, line, witness, []) | {'cueSeconds': cue['start']})
    return [r['note'] for r in current], [r['clock'] for r in current], changes
