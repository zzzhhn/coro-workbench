"""Commit a measured syllable sequence to a *new* arrangement draft.

Only this boundary converts quarter-beat positions into notation and recording
clocks. Any incomplete dependency leaves the prior foreground path intact.
"""
from __future__ import annotations

from bisect import bisect_left
from collections import Counter
import math

import numpy as np

from . import vocal_grid, vocal_patterns, vocal_sequence
from .lead_recovery import VERSION as RECOVERY_VERSION, _rows

VERSION = 'vocal-syllables-1'
OPENING = 'vocal-opening'


def eligible(grid, meter, notes, clock, shift):
    """A beat tracker can fit a steady bpm to a swung or freely sung line."""
    if (meter != [4, 4] or grid.get('timeSignature') != meter or len(notes) < 48
            or not 64 <= grid['bpm'] <= 168 or not -8 <= grid['offsetSeconds'] <= 8
            or not abs(shift) <= .06 or not grid.get('beatInlierFraction', 0) >= .72
            or not grid.get('beatResidualMedianSeconds', 1) <= .04
            or not grid.get('downbeatCoherence', 0) >= .65):
        return False
    if any(n.get('velocity', 1) <= 0 or n.get('id', '').startswith('vowel-') or
           any(n.get(k) for k in ('graceBefore', 'ornament', 'tuplet', 'sourceTuplet', 'locked')) for n in notes):
        return False
    rows = _rows((notes, clock))
    if not rows or any(r['clock'].get('wordId') is not None for r in rows):
        return False
    step = 15/grid['bpm']
    # Recording times can lead or lag the grid. The separate written clock
    # has to describe this exact notation before we can carry any row over.
    for r in rows:
        for key, at in (('scoreStartSeconds', r['note']['start']), ('scoreEndSeconds', r['stop'])):
            value = r['clock'].get(key)
            if (not isinstance(value, (int, float)) or
                    not abs(value - (grid['offsetSeconds'] + at*4*step)) <= .001):
                return False
    onsets = np.array([r['note']['start'] * 4 for r in rows])
    heard = (np.array([r['start'] for r in rows]) - grid['offsetSeconds'] - shift)/step
    return bool(np.mean(abs(onsets-np.round(onsets)) < .001) >= .90
                and np.mean(abs(heard-onsets) < .37) >= .72
                and np.mean(np.diff(onsets) <= 2) >= .32)


def _start(field, event, row):
    if row:
        return row['sourceStartSeconds'], row['sourceIds'], 'original'
    i = int(event.start)
    candidates = list(field.witnesses(i, event.midi, event.reason == 'sustain'))
    if candidates:
        key, attack = candidates[0]
        return attack['start'], [key], 'decoder'
    # The words inside a single decoded vowel share a carrier. An observed
    # consonant is an acoustic anchor, not an extra GAME event.
    return float(field.peak[vocal_grid.MIX, i]), [], 'spectral'


def _starts(field, ordered, timing, fragments):
    edges = []
    for n in ordered:
        if n.key in fragments:
            key, event = fragments[n.key]
            edges.append((event['start'], [key], 'decoder'))
        else:
            edges.append(_start(field, n, timing.get(n.key)))
    for j in range(1, len(ordered)):
        if (edges[j][0]-edges[j-1][0] >= .035 or
                (edges[j][2] == edges[j-1][2] == 'original' and edges[j][0] > edges[j-1][0])):
            continue
        # One attack can be assigned to the following syllable in the first
        # quantization. Resolve both against separate local acoustic peaks.
        for k in (j-1, j):
            n = ordered[k]
            if n.start % 1 or n.spoken or n.reason == 'linked':
                continue
            i = int(n.start)
            peak = float(field.peak[vocal_grid.MIX, i])
            direct = [(e['start'], [key], 'decoder') for key, e in field.witnesses(i, n.midi, False)
                      if abs(e['start']-peak) <= .055]
            if direct:
                edges[k] = direct[0]
            elif field.activity[0, i] >= 5 or field.novel[0, i] >= 6:
                edges[k] = peak, [], 'spectral'
        if edges[j][0]-edges[j-1][0] < .035:
            raise ValueError('Unresolved shared attack')
    return edges


def _emit(field, sequence, before, timing):
    notes, clock, changes = [], [], []
    ordered = sequence.ordered()
    if len({n.key for n in ordered}) != len(ordered):
        raise ValueError('Duplicate syllable')
    edges = _starts(field, ordered, timing, sequence.fragments)
    releases = sorted((r['sourceEndSeconds'], key) for key, r in timing.items())
    for index, event in enumerate(ordered):
        key, pitch = event.key, event.midi
        old = before.get(key)
        row = timing.get(key)
        start, end = float(event.start/4), float(event.end/4)
        a = float(field.t[0] + event.start*field.step)
        b = float(field.t[0] + event.end*field.step)
        t, ids, onset = edges[index]
        stop = edges[index+1][0] if index+1 < len(edges) else math.inf
        note = dict(old or dict(id=key, velocity=.7, origin='transcribed'), midi=pitch, start=start, duration=end-start)
        if event.spoken:
            note['vocalDelivery'] = 'spoken'
        if key in sequence.fragments:
            release, tail = sequence.fragments[key][1]['end'], 'decoder'
        elif key in sequence.joined:
            last = timing[sequence.joined[key]]
            release, tail = last['sourceEndSeconds'], 'decoder'
            ids = list(dict.fromkeys([*ids, *last['sourceIds']]))
        elif row and (old['start']+old['duration'] == end or
                      event.reason in ('vowel-release', 'vowel-landing', 'spoken-pattern')):
            release, tail = row['sourceEndSeconds'], 'original'
        else:
            # When several attacks become one vowel, prefer its observed
            # release. For a split, use the next measured consonant as a cap.
            i = bisect_left(releases, (b-field.step*.5,))
            matches = [(u, k) for u, k in releases[i:i+3] if u <= b+field.step*.65
                       and u > t+.025 and abs(before[k]['midi']-pitch) in (0, 12)]
            if matches:
                release, donor = min(matches, key=lambda x: abs(x[0]-b))
                tail = 'decoder'
                ids = list(dict.fromkeys([*ids, *timing[donor]['sourceIds']]))
            else:
                release, tail = float(b+field.shift), 'estimated'
        if stop < release-1e-6 or (tail == 'estimated' and abs(stop-b) < field.step*.5):
            release, tail = stop, 'next-attack'
        if not (0 <= t < release and 0 <= start < end and math.isfinite(release) and 0 <= pitch <= 127):
            raise ValueError('Inconsistent syllable clock')
        updated = dict(row or dict(noteId=key, wordId=None, fallback=False, consonantGapCandidate=False,
                                   vocalPhaseCorrectionSeconds=field.shift), sourceIds=ids,
                       sourceStartSeconds=t, sourceEndSeconds=release, scoreStartSeconds=a, scoreEndSeconds=b)
        if old != note or onset != 'original' or tail != 'original':
            i = int(event.start)
            updated.update(onsetEvidence=onset, releaseEvidence=tail)
            # A scoop's decoder names the tip, not the centre of the slide.
            raw_pitch = round(sequence.fragments[key][1]['midiFloat']) if event.reason == 'scooped-turn' else pitch
            changes.append(dict(noteId=key, reason=event.reason or 'gate', before=old, beforeTiming=row,
                                midi=pitch, startBeat=start, endBeat=end,
                                attack=round(float(field.activity[0, i]), 3),
                                timbreChange=round(float(field.novel[0, i]), 3),
                                centers=field.core[:, i].round(2).tolist(),
                                rawAttacks=[w[0] for w in field.witnesses(i, raw_pitch, event.reason == 'sustain')]))
        elif row:
            updated = row
        if key in sequence.linked and (old != note or row != updated):
            raise ValueError('Protected vocal connection changed')
        notes.append(note)
        clock.append(updated)
    if not sequence.linked.issubset(n['id'] for n in notes):
        raise ValueError('Missing vocal connection')
    return notes, clock, changes


def _receipts(report, before, timing, notes, clock, matches):
    """Carry only the verified identities through a split or a shorter gate.

    Newly measured returns require their own raw attack and a separately
    certified pattern. A spectral interpolation cannot inherit this receipt.
    """
    recovery = report.get('phraseRecovery')
    if not recovery or not recovery.get('events'):
        return {}
    if recovery.get('version') != RECOVERY_VERSION or recovery.get('referenceNotesUsed') is not False:
        raise ValueError('Unverified phrase evidence')
    current = {n['id']: (n, r) for n, r in zip(notes, clock)}
    retained, checked = {}, set()
    for event in recovery['events']:
        key = event['noteId']
        prior, r = before[key], timing[key]
        if (prior['midi'] != event['midi'] or prior['start'] != event['startBeat']
                or prior['start']+prior['duration'] != event['endBeat'] or r['sourceIds'] != event['sourceIds']
                or r['sourceStartSeconds'] != event['startSeconds'] or r['sourceEndSeconds'] != event['endSeconds']
                or not r['sourceIds'] or prior.get('vocalDelivery') == 'spoken' or key in checked):
            raise ValueError('Stale phrase identity')
        checked.add(key)
        if key not in current:
            continue
        n, row = current[key]
        if (n.get('vocalDelivery') == 'spoken' or row['sourceStartSeconds'] != r['sourceStartSeconds']
                or not set(row['sourceIds']).intersection(r['sourceIds'])):
            continue
        retained[key] = dict(event, midi=n['midi'], startBeat=n['start'], endBeat=n['start']+n['duration'],
                             endSeconds=row['sourceEndSeconds'], sourceIds=row['sourceIds'])
    passages = []
    for group in report.get('refrainSwitches', ()):
        events = [retained[e['noteId']] for e in group['events'] if e['noteId'] in retained]
        if events:
            passages.append(dict(group, events=events))
    phrases = []
    for phrase in recovery['phrases']:
        count = sum(phrase['startSeconds'] <= e['startSeconds'] < phrase['endSeconds'] for e in retained.values())
        if count:
            phrases.append(dict(phrase, noteCount=count))
    verified = set(retained)
    for key, proof in matches.items():
        n, row = current[key]
        if (key in checked or n.get('vocalDelivery') == 'spoken' or len(set(proof['peers'])) < 3
                or not verified.issuperset(proof['peers']) or not row['sourceIds']
                or row.get('onsetEvidence') == 'spectral'):
            continue
        retained[key] = dict(noteId=key, midi=n['midi'], startBeat=n['start'], endBeat=n['start']+n['duration'],
                             startSeconds=row['sourceStartSeconds'], endSeconds=row['sourceEndSeconds'],
                             sourceIds=row['sourceIds'], sequenceWitness=proof)
    events = [retained[n['id']] for n in notes if n['id'] in retained]
    return dict(phraseRecovery=dict(recovery, events=events, phrases=phrases),
                refrainSwitches=passages)


def refine(directory, notes, clock, grid, meter, mixed, lead, report, pair, check, *, isolated=None):
    if (not mixed or not lead or not eligible(grid, meter, notes, clock, report['phaseSeconds'])
            or report.get('manualNoteEdits') != 0 or report.get('referenceNotesUsed') is not False):
        return None
    field = vocal_grid.measure(directory, grid, report['phaseSeconds'], mixed, lead, check,
                               hashes=pair['stemSha256'])
    last = len(field.t)
    positions = np.array([int(n['start'] * 4) for n in notes])
    pitches = np.array([n['midi'] for n in notes])
    if positions[-1] >= last:
        return None
    mixed_hits, lead_hits, backing_hits = abs(field.core[:, positions]-pitches) < .75
    if mixed_hits.mean() < .40 or lead_hits.mean() < .14:
        return None
    # A correctly separated harmony need never sing the melody. Without a
    # common contour, require the mix and the foreground to support the same
    # attacks; leave turn-taking and masked words to the multi-voice pass.
    independent = backing_hits.mean() < .14
    if independent and (mixed_hits & lead_hits).mean() < .60:
        return None
    recovered = {e['noteId'] for e in report.get('phraseRecovery', {}).get('events', ())}
    sequence = vocal_sequence.propose(field, notes, clock, check, recovered=recovered, foreground_only=independent)
    before = {n['id']: n for n in notes}
    timing = {r['noteId']: r for r in clock}
    output, timeline, changes = _emit(field, sequence, before, timing)
    opening = [before[n.key] for n in sequence.opening]
    kept = {n['id'] for n in output+opening}
    if len(output) > len(notes)*1.6:
        return None
    # A clean measurement is different from a skipped one. In particular,
    # the arranger must not require a wrong note before it may plan breaths.
    updates = _receipts(report, before, timing, output, timeline, sequence.returns) if changes or opening or kept != set(before) else {}
    extra = dict(version=VERSION, status='measured', path='foreground' if independent else 'joint',
                 mixedContourSha256=vocal_grid.contour_digest(mixed),
                 changes=changes, reasons=dict(Counter(e['reason'] for e in changes)),
                 displaced=[dict(note=n, timing=timing[key]) for key, n in before.items() if key not in kept],
                 openingTiming=[timing[n['id']] for n in opening], added=len(kept-set(before)),
                 referenceNotesUsed=False, manualNoteEdits=0)
    if opening:
        extra['openingPulses'] = vocal_patterns.opening_pulses(field, sequence.opening, output[0]['start']*4)
    texture = vocal_patterns.exposed_loop(field, (opening or output)[0]['start']*4)
    if texture:
        extra['openingTexture'] = texture
    if updates:
        extra['beforeRecovery'] = report['phraseRecovery']
        extra['beforeSwitches'] = report.get('refrainSwitches', [])
    if independent and not opening and isolated is not None:
        # Keep the two paths separate: a second singer on the same pitch
        # can be a genuine answer. Reuse this measurement before anchors.
        from . import sung_phrasing, short_vowels
        check()
        stage = {**report, **updates, 'syllables': extra}
        after, times, proof = sung_phrasing.articulate(field, output, timeline, stage, isolated)
        if proof.get('moves'):
            old = {n['id']: n for n in output}
            rows = {r['noteId']: r for r in timeline}
            carried = _receipts(stage, old, rows, after, times, {})
            if carried:
                proof.update(beforeRecovery=stage['phraseRecovery'], beforeSwitches=stage.get('refrainSwitches', []))
            proof.update(mixedContourSha256=extra['mixedContourSha256'], incoming=len(output), outgoing=len(after))
            updates.update(carried, sungPhrasing=proof)
            output, timeline = after, times
        reserved = {e['noteId'] for e in stage.get('phraseRecovery', {}).get('events', [])}
        output, timeline, vowels = short_vowels.recover(directory, field, output, timeline, check,
                                                       protected=reserved)
        if vowels:
            extra['detachedVowels'] = vowels
            extra['added'] += len(vowels)
    selected = {n['id'] for n in output}
    updates.update(scoreNotes=len(output), syllables=extra,
                   foregroundUsed=sum(n['id'] in selected for n in pair['lead']))
    return output, timeline, opening, updates
