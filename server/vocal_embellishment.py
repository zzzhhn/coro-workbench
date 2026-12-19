"""Private pitch-approach experiment over a saved lead and acoustic evidence."""
from collections import Counter, defaultdict
from copy import deepcopy

import numpy as np

VERSION = 'voiced-scoop-1'


def _score_pair(prefix, body, by_source, by_id):
    left, right = by_source[prefix['id']], by_source[body['id']]
    if len(left) != 1 or len(right) != 1:
        return None
    a, b = left[0], right[0]
    a_note, b_note = by_id.get(a['noteId']), by_id.get(b['noteId'])
    if not a_note or not b_note or b_note['midi'] != body['midi']:
        return None
    if a == b and a['sourceIds'] == [prefix['id'], body['id']]:
        return a_note, b_note, a, b
    if (a['sourceIds'] == [prefix['id']] and b['sourceIds'] == [body['id']]
            and a_note['midi'] == prefix['midi']
            and abs(a_note['start'] + a_note['duration'] - b_note['start']) < 1e-6):
        return a_note, b_note, a, b
    return None


def _acoustic_shape(times, pitches, voiced, prefix, body):
    first, last = prefix['midi'], body['midi']
    arrival = body['start']
    mask = (times >= prefix['start'] - 1e-6) & (times < arrival + .12)
    t, p = times[mask & voiced], pitches[mask & voiced]
    local_times = times[mask]
    if (len(t) < 8 or t[0] > prefix['start'] + .02 + 1e-6
            or t[-1] < arrival + .10 - 1e-6
            or float(np.max(np.diff(t))) > .02001):
        return {}, ['insufficient-voicing']
    direction = 1 if last > first else -1
    progress = (p - first) * direction
    interval = abs(last - first)
    interior = np.flatnonzero((progress > .35) & (progress < interval - .35)
                             & (t < arrival + .045))
    visits_prefix = np.flatnonzero((np.abs(p - first) <= .35) & (t < arrival))
    body_window = t >= arrival
    target_frames = np.count_nonzero(body_window & (np.abs(p - last) <= .55))
    body_frame_total = np.count_nonzero(local_times >= arrival)
    support = target_frames / max(1, body_frame_total)
    runs = np.split(visits_prefix, np.flatnonzero(np.diff(visits_prefix) != 1) + 1)
    longest = max((t[r[-1]] - t[r[0]] + .01 for r in runs if len(r)), default=0.)
    evidence = {'targetSupport': float(support), 'stablePrefixSeconds': round(float(longest), 4),
                'interiorFrames': int(len(interior))}
    vetoes = []
    if not len(visits_prefix):
        vetoes.append('prefix-pitch-unconfirmed')
    if longest >= .07 - 1e-6:
        vetoes.append('stable-prefix')
    if support < .80:
        vetoes.append('target-pitch-unconfirmed')
    reached = np.flatnonzero((progress >= interval - .35) & (t >= arrival - .06))
    if len(interior) < 3 or t[interior[-1]] - t[interior[0]] < .02 - 1e-6 or not len(reached):
        vetoes.append('no-measured-slide')
    elif len(visits_prefix):
        bracketing = visits_prefix[visits_prefix < interior[0]]
        if not len(bracketing) or reached[0] <= interior[-1]:
            vetoes.append('no-measured-slide')
        else:
            chain = slice(bracketing[-1], reached[0] + 1)
            segment = progress[chain]
            backwards = float(np.max(np.maximum.accumulate(segment) - segment))
            largest_hop = float(np.max(np.abs(np.diff(segment))))
            evidence.update(reversalSemitones=round(backwards, 4), largestHopSemitones=round(largest_hop, 4))
            if backwards > .30 or largest_hop >= .70:
                vetoes.append('discontinuous-slide')
            else:
                shape = slice(0, reached[0] + 1)
                evidence['curve'] = [[round(float(second), 5), round(float(midi), 4)]
                                     for second, midi in zip(t[shape], p[shape])]
    return evidence, vetoes


def review_scoops(notes, timing, raw_events, contour, *, seconds_per_beat,
                  owns_span, reattack_at, boundary):
    """Return experimental notes and acoustic receipts without touching source data.

    ``owns_span`` must assess prefix and target independently in the supplied
    interval and must explicitly return status ``supported`` to allow a change.
    A positive pitch trajectory represents a bend, not a discrete grace note.
    """
    by_source = defaultdict(list)
    for row in timing:
        for source_id in row['sourceIds']:
            by_source[source_id].append(row)
    by_id = {note['id']: note for note in notes}
    order = {note['id']: index for index, note in enumerate(notes)}
    times = np.asarray(contour['time'], dtype=float)
    f0 = np.asarray(contour['f0'], dtype=float)
    pitches = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    voiced = (np.asarray(contour['activation']) >= .65) & np.isfinite(f0) & (f0 > 0)
    events = sorted(raw_events, key=lambda event: (event['start'], event['end']))
    changes, removed, receipts = {}, set(), []
    for i, (prefix, body) in enumerate(zip(events, events[1:])):
        start, arrival, end = prefix['start'], body['start'], body['end']
        duration = prefix['end'] - start
        interval = abs(prefix['midi'] - body['midi'])
        if not (abs(prefix['end'] - arrival) <= .025 and 1 <= interval <= 3
                and .06 <= duration <= min(.26, .5 * seconds_per_beat)
                and end - arrival >= max(.18, 1.5 * duration)):
            continue
        row = {'sourceIds': [prefix['id'], body['id']], 'sourcePitches': [prefix['midi'], body['midi']],
               'startSeconds': start, 'arrivalSeconds': arrival, 'endSeconds': end,
               'action': 'keep-A', 'vetoes': []}
        receipts.append(row)
        vetoes = row['vetoes']
        matched = _score_pair(prefix, body, by_source, by_id)
        if not matched:
            vetoes.append('score-map')
            continue
        left, right, timing_left, timing_right = matched
        if left.get('vocalDelivery') == 'spoken' or right.get('vocalDelivery') == 'spoken':
            vetoes.append('spoken')
            continue
        row['scoreNoteId'] = right['id']
        row['oldNotes'] = [deepcopy(left)] if left == right else [deepcopy(left), deepcopy(right)]
        if (left != right and order[right['id']] != order[left['id']] + 1) or any(
                note['id'] in changes or note['id'] in removed for note in (left, right)):
            vetoes.append('overlapping-score-map')
        if prefix.get('segment') != body.get('segment') or prefix.get('segment') is None:
            vetoes.append('raw-chunk-seam')
        neighbors = []
        if i:
            before = events[i - 1]
            neighbors.append((before, prefix, prefix['start'] - before['end']))
        if i + 2 < len(events):
            after = events[i + 2]
            neighbors.append((after, body, after['start'] - body['end']))
        if any(other['midi'] == source['midi'] and abs(gap) <= .12 for other, source, gap in neighbors):
            vetoes.append('nearby-repeated-pitch')
        if any(other['end'] - other['start'] <= .30 and abs(gap) <= .025 for other, _, gap in neighbors):
            vetoes.append('connected-short-run')
        if ((timing_left.get('wordId') != timing_right.get('wordId'))
                or (left.get('lyric') and not timing_left.get('wordId'))
                or (right.get('lyric') and not timing_right.get('wordId'))):
            vetoes.append('lyric-boundary')
        owner = owns_span(start, arrival, min(end, arrival + .12))
        row['ownership'] = owner
        if not owner or owner.get('status') != 'supported':
            vetoes.append('voice-ownership')
        if reattack_at(arrival):
            vetoes.append('pcm-reattack')
        nearby_edges = [] if boundary is None else np.asarray(boundary['edge'])[
            (np.asarray(boundary['time']) >= arrival - .05) & (np.asarray(boundary['time']) <= arrival + .05)]
        nearby_edges = np.asarray(nearby_edges)
        nearby_edges = nearby_edges[np.isfinite(nearby_edges)]
        if len(nearby_edges) < 3:
            vetoes.append('missing-phone-boundary')
        else:
            row['maxPhoneEdge'] = float(np.max(nearby_edges))
            if row['maxPhoneEdge'] >= .30:
                vetoes.append('phone-boundary')
        acoustic, shape_vetoes = _acoustic_shape(times, pitches, voiced, prefix, body)
        row.update(acoustic)
        vetoes.extend(shape_vetoes)
        if vetoes:
            row.pop('curve', None)
            continue
        row['gesture'] = 'glide-in'
        if left == right:
            row['action'] = 'annotate-existing-scoop'
            row['newNote'] = deepcopy(right)
            continue
        new = dict(right, start=left['start'], duration=right['start'] + right['duration'] - left['start'])
        if 'lyric' in left:
            new['lyric'] = left['lyric']
        changes[right['id']] = new
        removed.add(left['id'])
        row.update(action='replace-written-prefix', newNote=deepcopy(new))
    return [deepcopy(changes.get(note['id'], note)) for note in notes if note['id'] not in removed], receipts


def preview_onsets(notes, timing, raw_events, contour, *, owns_span, reattack_at, boundary):
    """Measure continuous pitch bends at the start of existing note attacks."""
    times = np.asarray(contour['time'], dtype=float)
    f0 = np.asarray(contour['f0'], dtype=float)
    pitches = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    voiced = (np.asarray(contour['activation']) >= .65) & np.isfinite(f0) & (f0 > 0)
    by_id = {row['noteId']: row for row in timing}
    raw = {event['id']: event for event in raw_events}
    matches = []
    source_counts = Counter(source_id for row in timing for source_id in row['sourceIds'])
    for index, note in enumerate(notes):
        row = by_id.get(note['id'])
        ids = row['sourceIds'] if row else []
        if (not ids or any(source_id not in raw or source_counts[source_id] != 1 for source_id in ids)
                or note.get('midi') is None or note.get('vocalDelivery') == 'spoken'):
            continue
        begin = min(raw[source_id]['start'] for source_id in ids)
        end = max(raw[source_id]['end'] for source_id in ids)
        if end - begin < .25:
            continue
        prefix = np.flatnonzero((times >= begin - 1e-6) & (times <= begin + .08) & voiced)
        if not len(prefix):
            continue
        start = prefix[0]
        target = note['midi']
        first_pitch = pitches[start]
        if not .8 <= abs(first_pitch - target) <= 3.:
            continue
        stable = voiced & (np.abs(pitches - target) <= .4)
        limit = min(end - .07, times[start] + .13001)
        landings = np.flatnonzero((times >= times[start] + .04 - 1e-6) & (times <= limit) & stable)
        for stop in landings:
            window = (times >= times[stop]) & (times < times[stop] + .07 - 1e-6)
            if window.sum() >= 6 and np.all(stable[window]):
                break
        else:
            continue
        approach = slice(start, stop + 1)
        if (stop - start < 4 or not voiced[approach].all()
                or np.max(np.diff(times[approach])) > .02001):
            continue
        curve = pitches[approach]
        motion = curve if target > first_pitch else -curve
        if np.max(np.abs(np.diff(curve))) >= .8 or np.max(np.maximum.accumulate(motion) - motion) > .5:
            continue
        neighbors = notes[max(0, index-1):index] + notes[index+1:index+2]
        neighbor_raw = [raw[source] for neighbor in neighbors
                        for source in by_id.get(neighbor['id'], {}).get('sourceIds', []) if source in raw]
        if any(other['midi'] == target and min(abs(other['end'] - begin), abs(other['start'] - end)) <= .12
               for other in neighbor_raw):
            continue
        settle = float(times[stop])
        if reattack_at(settle):
            continue
        if boundary is not None:
            t_boundary = np.asarray(boundary['time'])
            edges = np.asarray(boundary['edge'])[(t_boundary >= settle - .03) & (t_boundary <= settle + .03)]
            if np.any(edges > .10):
                continue
        owner = owns_span(float(times[start]), settle, settle + .07)
        if not owner or owner.get('status') != 'supported':
            continue
        matches.append({'action': 'render-recorded-onset', 'gesture': 'glide-in', 'vetoes': [],
                        'scoreNoteId': note['id'], 'sourceIds': ids, 'sourcePitches': [int(round(first_pitch)), target],
                        'startSeconds': begin, 'arrivalSeconds': settle, 'endSeconds': end,
                        'oldNotes': [deepcopy(note)], 'newNote': deepcopy(note), 'ownership': owner,
                        'curve': [[round(float(t), 5), round(float(p), 4)] for t, p in zip(times[approach], curve)]})
    return matches
