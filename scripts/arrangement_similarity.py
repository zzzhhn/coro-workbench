"""Offline comparison of different choir editions on a predeclared recording map.

No file-name lookup, key search, clock optimisation, or score generation.
A structural F1 is not a transcription score. Keep the strict checks alongside it.
"""
from __future__ import annotations

import argparse
from bisect import bisect_left, bisect_right
from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass, replace
import hashlib
import json
import math
from pathlib import Path

from scripts.ensemble_agreement import Event, counts, match, require


EPS = 1e-5
ROLES = ('lead', 'harmony', 'bass', 'percussion')


@dataclass(frozen=True)
class Sound:
    start: float
    end: float
    midi: int
    attack: bool = True


def _bar(score):
    top, bottom = score['timeSignature']
    require(top > 0 and bottom > 0, 'Invalid meter')
    return top * 4 / bottom


def _notes(part):
    notes = [n for n in part['notes'] if n['midi'] is not None and n.get('velocity', 1) > 0
             and n.get('vocalDelivery') != 'spoken' and not (part['role'] == 'lead' and
             n.get('vocalTask') in ('countervoice', 'opening-call', 'lead-response'))]
    ties = {n['tieTo']: n for n in notes if n.get('tieTo')}
    before = {n['id']: n for n in notes if n['id'] in ties}
    require(len(ties) == sum(bool(n.get('tieTo')) for n in notes) == len(before), 'Ambiguous tie')
    for n in notes:
        if n['id'] in ties:
            p = ties[n['id']]
            require(p['midi'] == n['midi'] and abs(p['start']+p['duration']-n['start']) < EPS,
                    'Tie across a gap or pitch change')
            continue
        stop = n
        while stop.get('tieTo'):
            require(stop['duration'] > 0, 'Invalid tie duration')
            stop = before[stop['tieTo']]
        yield Sound(n['start'], stop['start'] + stop['duration'], n['midi'])


def _collect(score):
    tracks = defaultdict(list)
    for part in score['parts']:
        require(part['role'] in ROLES, 'Expected choir parts')
        tracks[part['role']].extend(_notes(part))
    for chord in score.get('chords', []):
        for i, pitch in enumerate(chord['pitches']):
            sound = Sound(chord['start'], chord['start'] + chord['duration'], pitch)
            tracks['chords'].append(sound)
            if i == 0:
                tracks['roots'].append(sound)
    for notes in tracks.values():
        require(all(type(n.midi) is int and 0 <= n.midi <= 127 and 0 <= n.start < n.end
                    <= score['measures'] * _bar(score) + EPS for n in notes), 'Invalid pitch or interval')
    return tracks


def _project(tracks, rows):
    # Clip held notes without fabricating attacks after a cut. Neighbouring
    # windows are coalesced upstream, so an ordinary barline is transparent.
    result = defaultdict(list)
    for a, b, x, y in rows:
        rate = (y - x) / (b - a)
        for role, notes in tracks.items():
            for n in notes:
                if n.end <= a + EPS or n.start >= b - EPS:
                    continue
                start = x + max(0., n.start-a) * rate
                end = x + (min(n.end, b)-a) * rate
                result[role].append(Sound(start, end, n.midi, n.attack and n.start >= a-EPS))
    return result


def _recorded(score):
    audio = score['originalAudio']
    size = _bar(score)
    q, offset = 60 / audio['tempo'], audio['offsetSeconds']
    meta = score.get('arrangement', {})
    bars = meta.get('measureMap', list(range(1, score['measures'] + 1)))
    require(score['tempo'] == audio['tempo'] and math.isfinite(offset) and 0 < q < math.inf
            and not meta.get('options', {}).get('transpose') and len(bars) == score['measures']
            and all(type(b) is int and b > 0 for b in bars) and bars == sorted(set(bars)),
            'Need an untransposed draft with a constant clock and increasing measure map')
    rows = []
    for i, b in enumerate(bars):
        t = offset + (b-1)*size*q
        if i and b == bars[i-1]+1:
            rows[-1][1], rows[-1][3] = (i+1)*size, t+size*q
        else:
            rows.append([i*size, (i+1)*size, t, t+size*q])
    return _project(_collect(score), rows)


def _kit(midi):
    if midi in (35, 36):
        return 36
    if midi in (37, 38, 39, 40):
        return 38
    return None


def _attacks(left, right, species, radius=.25):
    # Equal-radius, same-label interval matching: the earliest compatible
    # sliding pair leaves the longest available suffix on both sides.
    def groups(notes):
        bins = defaultdict(list)
        for n in notes:
            label = species(n.midi)
            if n.attack and label is not None:
                bins[label].append(n.start)
        return bins

    a, b = groups(left), groups(right)
    total = lambda bins: sum(len(seq) for seq in bins.values())
    hits = 0
    for k in a.keys() & b.keys():
        u, v = sorted(a[k]), sorted(b[k])
        i = j = 0
        while i < len(u) and j < len(v):
            if abs(u[i]-v[j]) <= radius + EPS:
                hits += 1
                i += 1
                j += 1
            elif u[i] < v[j]:
                i += 1
            else:
                j += 1
    return hits, total(a), total(b)


def _ordered_attacks(left, right, radius=.25):
    """Maximum one-to-one match in melodic order within the same time window."""
    a, b = (sorted((n for n in seq if n.attack), key=lambda n: n.start) for seq in (left, right))
    if any(q.start-p.start <= EPS for seq in (a, b) for p, q in zip(seq, seq[1:])):
        return None  # No arbitrary ordering of concurrent attacks.
    starts = [n.start for n in b]
    # tails[k] is the earliest possible end in b of a chain of k+1 matches.
    # Visit candidates backwards so one reference attack cannot extend itself.
    tails = []
    for note in a:
        lo = bisect_left(starts, note.start-(radius+EPS))
        hi = bisect_right(starts, note.start+(radius+EPS))
        for j in range(hi-1, lo-1, -1):
            if b[j].midi != note.midi or abs(starts[j]-note.start) > radius + EPS:
                continue
            place = bisect_left(tails, j)
            if place == len(tails):
                tails.append(j)
            else:
                tails[place] = j
    return len(tails), len(a), len(b)


def _occupied(notes, width, *, anchor=False):
    spans = defaultdict(lambda: defaultdict(list))
    for n in notes:
        for i in range(math.floor(n.start/width), math.ceil(n.end/width)):
            start = max(i*width, n.start)
            end = min(i*width+(min(1, width) if anchor else width), n.end)
            if end > start+EPS:
                spans[i][n.midi % 12].append((start, end))
    result = set()
    for i, pitches in spans.items():
        candidates = []
        for pc, intervals in pitches.items():
            duration = last = 0.
            intervals.sort()
            for lo, hi in intervals:
                duration += max(0., hi - max(last, lo))
                last = max(last, hi)
            if anchor:
                candidates.append((-round(duration, 6), intervals[0][0], pc))
            elif duration >= .25-EPS:
                result.add((i, pc))
        if candidates:
            result.add((i, min(candidates)[2]))
    return result


def _intersection(a, b):
    return len(a & b), len(a), len(b)


def _frames(notes, step, octave):
    return {(i, n.midi if octave else n.midi % 12) for n in notes
            for i in range(math.ceil(n.start/step-.5), math.ceil(n.end/step-.5))}


def _mean(rows):
    return sum(rows)/len(rows) if None not in rows else None


def evaluation_copy(candidate, source):
    """Recover a cut edition's recording clock without resyncing its playback."""
    job = source.get('id')
    audio = source.get('originalAudio')
    require(isinstance(job, str) and job and isinstance(audio, dict)
            and all(p.get('source', {}).get('kind') == 'audio'
                    and p['source'].get('pipeline', {}).get('jobId') == job
                    for p in (source, candidate)), 'Expected the original draft of the same audio job')
    require(not source.get('arrangement') and source['timeSignature'] == candidate['timeSignature']
            and 0 < source['tempo'] == candidate['tempo'] == audio['tempo'] < math.inf
            and not any(s['tool'].startswith('tempo-') for p in source.get('parts', [])
                        for s in p.get('symbols', [])), 'Source and edition need the same constant clock')
    bars = candidate.get('arrangement', {}).get('measureMap')
    require(isinstance(bars, list) and bars and len(bars) == candidate['measures']
            and all(type(b) is int and 1 <= b <= source['measures'] for b in bars)
            and bars == sorted(set(bars)) and audio.get('alignedThroughBar', source['measures']) >= bars[-1],
            'Need an increasing measure map inside the aligned source')
    require(candidate.get('originalAudio', audio) == audio, 'Conflicting recording clocks')
    return deepcopy({**candidate, 'originalAudio': audio})


def meets_target(score, target):
    require(0 <= target <= 1, 'Target must be a fraction from 0 to 1')
    return score is not None and score >= target


def compare(reference, candidate, mapping, *, strict=True, reference_lead_octaves=0):
    """Rows contain [first beat, past-last beat, first second, past-last second]."""
    require(type(reference_lead_octaves) is int and reference_lead_octaves in (-1, 0, 1),
            'Declare a single reference lead octave before evaluation')
    size = _bar(reference)
    duration = candidate['originalAudio']['duration']
    require(mapping and 0 < duration < math.inf and all(
        not symbol['tool'].startswith('tempo-') or (score is reference and symbol['beat'] >= mapping[-1][1])
        for score in (reference, candidate)
        for part in score['parts'] for symbol in part.get('symbols', [])), 'Need a fixed recording clock')
    ref, pred = _collect(reference), _recorded(candidate)
    totals = defaultdict(lambda: [0, 0, 0])
    single = all(sum(1 for p in score['parts'] if p['role'] == 'lead' and any(_notes(p))) == 1
                 for score in (reference, candidate))

    def add(key, row):
        totals[key] = [n + m for n, m in zip(totals[key], row, strict=True)]

    last_beat = last_sec = 0
    for a, b, x, y in mapping:
        require(last_beat <= a < b <= size*reference['measures']+EPS and last_sec <= x < y <= duration+EPS
                and all(abs(t/size-round(t/size)) < EPS for t in (a, b)), 'Invalid or unordered map')
        last_beat, last_sec = b, y
        q = (y-x)/(b-a)
        one, two = _project(ref, [(a, b, 0, b-a)]), _project(pred, [(x, y, 0, b-a)])
        add('melody', _attacks(one['lead'], two['lead'], lambda m: m % 12))
        # Preserve both results. A declared difference in the written register
        # applies to every mapped region and singer. No search or local folding.
        written = one['lead']
        concert = [replace(n, midi=n.midi + 12 * reference_lead_octaves) for n in written]
        require(all(0 <= n.midi <= 127 for n in concert), 'Lead register falls outside MIDI range')
        add('writtenLead', _attacks(written, two['lead'], int))
        add('exactLead', _attacks(concert, two['lead'], int))
        if single:
            seq = _ordered_attacks(concert, two['lead'])
            if seq is None:
                single = False
            else:
                add('orderedLead', seq)
        add('exactLead50ms', _attacks(concert, two['lead'], int, radius=.05/q))
        add('leadTime', _attacks(one['lead'], two['lead'], lambda _: 1))
        add('bassTime', _attacks(one['bass'], two['bass'], lambda _: 1))
        add('kit', _attacks(one['percussion'], two['percussion'], _kit))
        add('vp', _attacks(one['percussion'], two['percussion'], lambda m: m))
        for label, roles in [('harmony', ['harmony', 'bass']), ('inner', ['harmony']),
                             ('bass', ['bass']), ('chords', ['chords']), ('roots', ['roots'])]:
            add(label, _intersection(*(_occupied([n for r in roles for n in track[r]], size/2,
                                                 anchor=label in ('bass', 'roots')) for track in (one, two))))
        if not strict:
            continue
        for role in ROLES:
            notes = [one[role], two[role]]
            events = [[Event(n.start*q, n.end*q, n.midi, '', None) for n in seq if n.attack] for seq in notes]
            for name, options in [('onset', {}), ('release', {'release': True}), ('attacks', {'timing': True})]:
                m = match(*events, **options)
                add((role, name), (m['matched'], m['reference'], m['predicted']))
            for name in ('pitchClass', 'absolute'):
                add((role, name), _intersection(*(_frames(seq, .01/q, name == 'absolute') for seq in notes)))
    all_rows = {k: counts(*values) for k, values in totals.items()}
    ordered = all_rows.pop('orderedLead', None)
    lead = dict(referenceOctaves=reference_lead_octaves, toleranceQuarterBeats=.25,
                ordered=ordered if single else None, targetMetric='ordered' if single else 'exact',
                asWritten=all_rows.pop('writtenLead'), exact=all_rows.pop('exactLead'),
                exact50ms=all_rows.pop('exactLead50ms'))
    pulse = 'kit' if ref['percussion'] else 'bassTime'
    layers = {k: all_rows[k] for k in ('melody', 'harmony', 'bass')}
    layers['rhythm'] = {'f1': _mean([all_rows[k]['f1'] for k in ('leadTime', pulse)])}
    score = _mean([m['f1'] for m in layers.values()])
    return dict(protocol='choir-structure-1', leadAudit=lead, score=score, passed=score is not None and score >= .85,
                pulse='kit' if pulse == 'kit' else 'bass', layers=layers,
                referenceBars=sum((b-a)/size for a, b, _, _ in mapping),
                mappedSeconds=sum(y-x for _, _, x, y in mapping), duration=duration,
                detail={r: {key[1]: value for key, value in all_rows.items() if isinstance(key, tuple)
                            and key[0] == r} for r in ROLES} if strict else {},
                **{k: row for k, row in all_rows.items() if isinstance(k, str) and k not in layers})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ('reference', 'candidate', 'map'):
        parser.add_argument('--'+label, type=Path, required=True)
    parser.add_argument('--source', type=Path, help='Uncut draft of the same job for a detached edition')
    parser.add_argument('--target', type=float, help='Require this unrounded score in [0, 1]')
    parser.add_argument('--lead-target', type=float,
                        help='Require pitch and octave within 1/4 beat, preserving order for a single melody')
    parser.add_argument('--reference-lead-octaves', type=int, default=0, choices=(-1, 0, 1),
                        help='Declared written-to-sounding octave correction for leadAudit only')
    opts = parser.parse_args()
    payloads = {k: p.read_bytes() for k, p in vars(opts).items() if isinstance(p, Path)}
    inputs = {k: json.loads(v) for k, v in payloads.items()}
    candidate = inputs['candidate']
    if opts.source is not None:
        candidate = evaluation_copy(candidate, inputs['source'])
    elif 'originalAudio' not in candidate:
        parser.error('Detached edition: supply --source with the uncut draft from this job')
    report = compare(inputs['reference'], candidate, inputs['map'],
                     reference_lead_octaves=opts.reference_lead_octaves)
    lead = report['leadAudit']
    if opts.lead_target is not None:
        metric = lead[lead['targetMetric']]
        lead.update(target=opts.lead_target, meetsTarget=meets_target(metric['f1'], opts.lead_target))
    if opts.target is not None:
        report.update(target=opts.target, meetsTarget=meets_target(report['score'], opts.target))
    report['sha256'] = {k: hashlib.sha256(v).hexdigest() for k, v in payloads.items()}
    print(json.dumps(report, allow_nan=False, indent=2))
    return 0 if report.get('meetsTarget', True) and lead.get('meetsTarget', True) else 1


if __name__ == '__main__':
    raise SystemExit(main())
