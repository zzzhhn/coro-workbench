"""Recover a dropped vocal phrase from unchanged mixed-vocal notation.

Only a fresh dual decode has both clocks. Neither a backing score nor a song
identifier is an input. A separator can move a whole refrain to the other
output, so look for returning pitch/rhythm cells and continuity with the tune.
"""
from __future__ import annotations

from bisect import bisect_left
from collections import defaultdict

import numpy as np

VERSION = 'lead-phrase-return-2'


def _rows(line):
    notes, timing = line
    clocks = {r['noteId']: r for r in timing}
    if len(notes) != len(clocks) or len(timing) != len(notes) or len({n['id'] for n in notes}) != len(notes):
        return []
    rows = []
    for n in notes:
        clock = clocks.get(n['id'])
        # A contour-only spoken cue has a valid clock but no GAME attack.
        # It still occupies time and can never be a sung recovery candidate.
        spoken = n.get('vocalDelivery') == 'spoken'
        if (not clock or clock.get('fallback') is not False
                or not (clock.get('sourceIds') or (spoken and clock.get('sourceIds') == []))
                or n.get('origin') != 'transcribed' or n.get('lyric') or type(n['midi']) is not int):
            return []
        a, b = clock['sourceStartSeconds'], clock['sourceEndSeconds']
        if (not 0 <= a < b or not np.isfinite(b) or not n['duration'] > 0 or not n['start'] >= 0
                or not np.isfinite(n['start'] + n['duration'])
                or rows and (a < rows[-1]['end'] - .001 or n['start'] < rows[-1]['stop'] - 1e-6)):
            return []
        rows.append(dict(note=n, clock=clock, start=a, end=b, stop=n['start']+n['duration'], midi=n['midi']))
    return rows


def _returns(rows, beat, present):
    """Distinguish a repeated pattern from a reprise of the existing solo."""
    cells = defaultdict(list)
    repeated = set()
    supported = set()
    # The foreground decode can use different event IDs. Require independent
    # attacks at the same pitch and time, not merely a sustained common tone.
    starts = [r['start'] for r in present]
    anchors = []
    for row in rows:
        i = bisect_left(starts, row['start']-.04)
        while i < len(present) and starts[i] <= row['start']+.04:
            if (present[i]['midi'] == row['midi']
                    and present[i]['note'].get('vocalDelivery') != 'spoken'):
                anchors.append(i)
                break
            i += 1
        else:
            anchors.append(None)

    def matches(a, offsets, t, other):
        return abs(a-t) >= 6*beat and all(abs(x-y) <= .35*beat for x, y in zip(other, offsets))

    for i in range(len(rows)-3):
        cell = rows[i:i+4]
        if any(r['note'].get('vocalDelivery') == 'spoken' for r in cell):
            continue
        pitches = tuple(r['midi'] for r in cell)
        if len(set(pitches)) < 3:
            continue
        a = cell[0]['start']
        offsets = tuple(r['start']-a for r in cell[1:])
        if offsets[-1] > 5*beat:
            continue
        for j, t, earlier, _ in cells[pitches]:
            if matches(a, offsets, t, earlier):
                repeated.update(range(j, j+4))
                repeated.update(range(i, i+4))
                break
        verified = len(set(anchors[i:i+4]) - {None}) >= 2
        cells[pitches].append((i, a, offsets, verified))
    for occurrences in cells.values():
        witnesses = [(t, offsets) for _, t, offsets, verified in occurrences if verified]
        for i, a, offsets, _ in occurrences:
            if any(matches(a, offsets, t, other) for t, other in witnesses):
                supported.add(i)
    return repeated, supported


def _rms(levels, start, end):
    values = levels[round(start*100):round(end*100)]
    return float(np.sqrt(np.mean(values**2))) if len(values) else 0.


def _empty_runs(rows, present, absent, gap):
    """Check occupancy independently in seconds and in beats, including held notes."""
    ends = [r['end'] for r in present]
    stops = [r['stop'] for r in present]
    used = {s for r in present for s in r['clock']['sourceIds']}
    run = []
    for index, row in enumerate(rows):
        note = row['note']
        pos = bisect_left(ends, row['start']+.001)
        pos_beat = bisect_left(stops, note['start']+1e-6)
        free = (note['id'] in absent and note.get('vocalDelivery') != 'spoken'
                and not used.intersection(row['clock']['sourceIds']) and pos == pos_beat
                and (pos == len(present) or (row['end'] <= present[pos]['start']+.001
                     and row['stop'] <= present[pos]['note']['start']+1e-6)))
        if run and (not free or row['start']-rows[run[-1]]['end'] > gap):
            yield run
            run = []
        if free:
            run.append(index)
    if run:
        yield run


def _interior(rows, present, run, boundary, absent, time, curve, vocal, recording,
              beat, low, high, volume, share):
    """Look for an intact line between two anchors when the full run failed."""
    if not 0 < boundary < len(present) or len(run) < 4:
        return None
    left, right = present[boundary-1:boundary+1]
    if any(p['note'].get('vocalDelivery') == 'spoken' for p in (left, right)):
        return None
    first, last = rows[run[0]], rows[run[-1]]
    chain = [left]
    blocked = first['start'] - left['end'] > .075
    if blocked:
        # A short neighbour can bridge the sung line even when its printed
        # onset overlaps the existing note. Never insert that neighbour.
        if not run[0]:
            return None
        prior = rows[run[0]-1]
        if (prior['note']['id'] not in absent or prior['note'].get('vocalDelivery') == 'spoken'
                or prior['start'] < left['end']-.001 or prior['note']['start'] >= left['stop']-1e-6
                or prior['end']-prior['start'] > beat or abs(left['midi']-prior['midi']) > 2
                or abs(first['midi']-prior['midi']) > 2 or abs(right['midi']-last['midi']) > 5):
            return None
        chain.append(prior)
    chain.extend(rows[i] for i in run)
    chain.append(right)
    if any(abs(b['start']-a['end']) > .075 for a, b in zip(chain, chain[1:])):
        return None

    core = []
    hits = total = 0
    previous = left['midi']
    for i in run:
        row = rows[i]
        lo, hi = np.searchsorted(time, (row['start'], row['end']))
        body = curve[lo:hi]
        pitch = row['midi']
        fit = int(np.count_nonzero(np.abs(body-pitch) <= .8))
        if (len(body) < 6 or fit < .40*len(body) or not low-2 <= pitch <= high+2
                or abs(pitch-previous) > 5):
            break
        core.append(row)
        hits += fit
        total += len(body)
        previous = pitch
    # Only one kind of boundary can be ambiguous. A blocked neighbour needs
    # support all the way through. A weak tail stays in the raw evidence.
    remaining = len(run)-len(core)
    if (blocked and remaining) or (not blocked and remaining < 2):
        return None
    if len(core) < 3 or hits < .65*total or len({row['midi'] for row in core}) < 2:
        return None
    a, b = first['start'], core[-1]['end']
    level = _rms(vocal, a, b)
    fraction = level/max(1e-5, _rms(recording, a, b))
    if b-a < 3*beat or level < .70*volume or fraction < max(.20, .7*share):
        return None
    return core, dict(method='blocked-attack' if blocked else 'supported-prefix',
                      startSeconds=a, endSeconds=b, noteCount=len(core), pitchSupport=round(hits/total, 4),
                      relativeLevel=round(float(level/volume), 4), vocalShare=round(fraction, 4))


def recover_phrases(mixed, selected, absent, contour, lead, vocal, recording, beat, *, stereo_path=None, check=lambda: None):
    """Copy only complete, supported spans of the original mixed GAME line."""
    audit = dict(version=VERSION, motifPolicy='foreground-witness-1', events=[], phrases=[], referenceNotesUsed=False)
    unchanged = (*selected, audit)
    if len(absent) < 4 or not contour or not 0 < beat <= 3:
        return unchanged
    rows, present = _rows(mixed), _rows(selected)
    if not rows or not present:
        return unchanged
    t, hz, act = (contour[k] for k in ('time', 'f0', 'activation'))
    if (len(t) < 8 or t.shape != hz.shape or t.shape != act.shape or np.any(np.diff(t) <= 0)
            or min(len(lead)/100, len(vocal)/100, len(recording)/100, t[-1])+.08 < rows[-1]['end']
            or any(not np.all(np.isfinite(x)) for x in (lead, vocal, recording, t, act, hz))):
        return unchanged
    curve = np.where((hz > 55) & (act >= .5), 69 + 12*np.log2(np.maximum(1, hz)/440), np.nan)
    anchors = []
    for row in present:
        a, b = row['start'], row['end']
        level = _rms(vocal, a, b)
        if (row['note'].get('vocalDelivery') != 'spoken' and level > 1e-4
                and _rms(lead, a, b) >= .55*level):
            anchors.append((row['midi'], level, level/max(1e-5, _rms(recording, a, b))))
    if len(anchors) < 8:
        return unchanged
    center, volume, share = np.median(anchors, axis=0)
    low, high = np.percentile(np.array(anchors)[:, 0], [5, 95])
    repeated, supported = _returns(rows, beat, present)
    starts = [r['start'] for r in present]
    accepted = []
    runs = list(_empty_runs(rows, present, absent, min(1.3, max(.75, 2*beat))))
    for run in runs:
        if len(run) < 4:
            continue
        first, last = rows[run[0]], rows[run[-1]]
        a, b = first['start'], last['end']
        lengths = [rows[i]['end']-rows[i]['start'] for i in run]
        pitches = [rows[i]['midi'] for i in run]
        if sum(lengths) < 2*beat or sum(lengths) < .55*(b-a) or len(set(pitches)) < 2:
            continue
        # An independent response can occupy an entire rest. Require either a
        # recurring, connected line or a short break inside the same utterance.
        neighbors = []
        motifs = len(repeated.intersection(run))
        # A backing response can repeat inside one gap, or in many rests.
        # At least one whole cell must also have a foreground witness elsewhere.
        witnesses = sum(i in supported for i in run[:-3])
        boundary = bisect_left(starts, a)
        for j, edge, left in [(boundary-1, first, True), (boundary, last, False)]:
            if not 0 <= j < len(present):
                continue
            partner = present[j]
            gap = a-partner['end'] if left else partner['start']-b
            leap = abs(partner['midi']-edge['midi'])
            pickup = (left and gap < .1 and partner['end']-partner['start'] <= .65*beat
                      and motifs >= 8 and run[0] in repeated)
            if partner['note'].get('vocalDelivery') != 'spoken' and (leap <= 5 or pickup and leap <= 12):
                neighbors.append(gap)
        connected = len(neighbors) == 2 and max(neighbors) <= .14
        returning = witnesses and motifs >= 4 and neighbors and min(neighbors) <= min(.90, 1.5*beat)
        if not (connected or returning):
            continue
        # A separator switch inside a word group is not a new phrase. Include
        # up to two beats of its already printed pickup in the pitch check.
        context = []
        if motifs == len(run):
            for prior in reversed(present[max(0, boundary-4):boundary]):
                next_start = context[-1]['start'] if context else a
                if (next_start-prior['end'] > .075 or a-prior['start'] > 2*beat
                        or prior['note'].get('vocalDelivery') == 'spoken'):
                    break
                context.append(prior)
        on, voiced, total = 0, 0, 0
        for row in [rows[i] for i in run] + context:
            lo, hi = np.searchsorted(t, (row['start'], row['end']))
            body = curve[lo:hi]
            on += int(np.sum(np.abs(body-row['midi']) <= .8))
            voiced += int(np.isfinite(body).sum())
            total += len(body)
            if row is last and (total < 8 or on < .4*total or voiced < .6*total):
                break
        level = _rms(vocal, a, b)
        ratio = level/max(1e-5, _rms(recording, a, b))
        if (total < 8 or on < .55*total or voiced < .66*total
                or level < .48*volume or ratio < max(.12, .5*share)
                or abs(np.median(pitches)-center) > 4
                or sum(low-2 <= p <= high+2 for p in pitches) < .8*len(run)):
            continue
        accepted.extend(rows[i] for i in run)
        audit['phrases'].append(dict(startSeconds=a, endSeconds=b, noteCount=len(run),
            returningNotes=motifs, foregroundMotifs=witnesses, connected=connected,
            contextNotes=len(context), pitchSupport=round(on/total, 4),
            relativeLevel=round(float(level/volume), 4), vocalShare=round(ratio, 4)))
    if stereo_path is not None:
        from .stereo_vocal import stereo_returns
        printed = {row['note']['id'] for row in present}
        chosen = {row['note']['id'] for row in accepted}
        eligible = {i for run in _empty_runs(rows, present, absent-chosen, beat) for i in run}
        for more, passage in stereo_returns(stereo_path, rows, printed, eligible, recording,
                                           volume, low, high, beat, check):
            accepted.extend(more)
            audit['phrases'].append(passage)
    chosen = {r['note']['id'] for r in accepted}
    for run in runs:
        if len(run) < 4 or any(rows[i]['note']['id'] in chosen for i in run):
            continue
        boundary = bisect_left(starts, rows[run[0]]['start'])
        result = _interior(rows, present, run, boundary, absent, t, curve, vocal, recording,
                           beat, low, high, volume, share)
        if result:
            core, passage = result
            accepted.extend(core)
            audit['phrases'].append(passage)
    if not accepted:
        return unchanged
    audit['phrases'].sort(key=lambda x: x['startSeconds'])
    accepted.sort(key=lambda x: x['start'])
    combined = sorted(present + accepted, key=lambda r: r['start'])
    # Do not create a tie or a slur into an unrelated take.
    ids = {r['note']['id'] for r in combined}
    if len(ids) != len(combined) or any(r['note'][k] not in ids for r in accepted
                                       for k in ('tieTo', 'slurTo') if k in r['note']):
        return unchanged
    audit['events'] = [dict(noteId=r['note']['id'], midi=r['midi'], startBeat=r['note']['start'],
                            endBeat=r['stop'], startSeconds=r['start'], endSeconds=r['end'],
                            sourceIds=r['clock']['sourceIds']) for r in accepted]
    return [r['note'] for r in combined], [r['clock'] for r in combined], audit
