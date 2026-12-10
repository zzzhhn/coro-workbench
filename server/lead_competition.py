"""Warning-only test for shared-voice passages: is another line competing for "lead"?

The lead ownership abstention (``lead_ownership``) only speaks where the
backing branch clearly dominates. Where both KARA2 branches sound, it stays
silent, and silence must not read as "accepted". This separate test lists the
phrases where two views of the same recording point at two different lines:

* the written lead notes are duplicated in the backing branch (a concurrent
  voice, by at least two independent readings of that branch),
* the separated lead branch does not carry those written pitches, and
* the lead branch carries a different sustained pitch at the same time, which
  is also measurable in the full vocal stem.

Duplication alone, loudness alone or another pitch alone never lists anything,
and a lead branch that sings the written pitch (unison) is never a conflict.
A listed phrase does not say which line is the lead or that a note is wrong:
no singer identity is known. Nothing is refused, removed or rewritten; the
ownership abstention stays the only automatic exclusion.

Contract (``project.source.analysis.leadIdentityDisputes``): ``{version,
partId, intervals: [{startBeat, endBeat, startSeconds, endSeconds, reason:
'competing-line', noteIds, leadBranchPitches, evidence}], coverage:
{totalNotes, sharedNotes, testedNotes, conflictNotes, disputedNotes}}``.
The field is written whenever the test ran, also with no intervals, so
"tested, nothing listed" differs from "not tested" (field absent). Notes
outside ``sharedNotes`` could not be assessed by this test.
"""
from __future__ import annotations

import copy
import logging
from pathlib import Path

from . import lead_ownership as ownership
from .lead_phrase_review import _clip, _finite, _time_map
from .storage import Cancelled, atomic_json

VERSION = 'lead-identity-disputes-1'
PART_ID = ownership.PART_ID
REASON = 'competing-line'
EVIDENCE_FILE = 'lead-identity-dispute-evidence.json'

# Frozen before any scoring (2026-12-10 preregistration, separate from the
# abstention's). Line measurement, loudness gate, breath and bridge are the
# abstention's own. Heuristics; no singer-labelled reference exists.
LIMITS = {
    'sharedFloorDb': -10., 'minimumBackingReadings': 2,
    'searchSemitones': 11, 'excludedNeighbourSemitones': 1, 'lowestMidi': 48, 'highestMidi': 84,
    'minimumConflictNotes': 3, 'minimumPhraseBeats': 2.,
    'breathGapSeconds': ownership.LIMITS['breathGapSeconds'], 'bridgeNotes': ownership.LIMITS['bridgeNotes'],
    'maximumPitches': 8,
}
NAMES = ('C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B')


def _name(midi: int) -> str:
    return f'{NAMES[midi % 12]}{midi // 12 - 1}'


def _many(lines, branch: str, start: float, end: float, midis: list[int], gate: float) -> list[dict]:
    """One read of the span for several pitches when the reader supports it."""
    many = getattr(lines, 'many', None)
    if many is not None:
        return many(branch, start, end, midis, gate)
    return [lines(branch, start, end, midi, gate) for midi in midis]


def _candidates(midi: int) -> list[int]:
    """Bounded search: other pitches within a seventh, without the written pitch's neighbours."""
    low = max(LIMITS['lowestMidi'], midi - LIMITS['searchSemitones'])
    high = min(LIMITS['highestMidi'], midi + LIMITS['searchSemitones'])
    return [pitch for pitch in range(low, high + 1) if abs(pitch - midi) > LIMITS['excludedNeighbourSemitones']]


def _collapse(alternates: list[dict]) -> list[dict]:
    """Adjacent semitones share one spectral lobe: keep the strongest of each run (reporting only, no gate)."""
    kept, run = [], []
    for item in sorted(alternates, key=lambda a: a['midi']) + [None]:
        if item is not None and (not run or item['midi'] - run[-1]['midi'] == 1):
            run.append(item)
            continue
        if run:
            kept.append(max(run, key=lambda a: (a['strength'], a['leadFraction'], -a['midi'])))
        run = [item] if item is not None else []
    return kept


def _rows(project: dict, part: dict, evidence: dict, lines) -> list[dict]:
    rows, context = ownership._measure(project, part, evidence)
    gate = context['gate']
    for row in rows:
        row.update(shared=False, tested=False, unison=False, conflict=False, alternates=[])
        if 'marginDb' not in row or row['marginDb'] <= LIMITS['sharedFloorDb']:
            continue  # no concurrent backing voice here: this test has nothing to compare
        backing_line, readings = ownership._backing_readings(row, context, lines)
        row.update(backingLine=backing_line, readings=readings)
        if sum(readings.values()) < LIMITS['minimumBackingReadings']:
            continue
        row['shared'] = True
        candidates = _candidates(row['midi'])
        lead = _many(lines, 'lead', row['start'], row['end'], [row['midi']] + candidates, gate)
        row['leadLine'] = lead[0]
        if lead[0].get('fraction') is None:
            continue  # the lead branch could not be measured over this span
        row['tested'] = True
        if lead[0].get('state') == 'yes':
            row['unison'] = True  # both branches sing the written pitch: never a conflict
            continue
        heard = [(pitch, state) for pitch, state in zip(candidates, lead[1:]) if state.get('state') == 'yes']
        if not heard:
            continue
        pitches = [pitch for pitch, _ in heard]
        vocals = _many(lines, 'vocals', row['start'], row['end'], pitches, gate)
        mix = _many(lines, 'mix', row['start'], row['end'], pitches, gate)
        alternates = [{'midi': pitch, 'leadFraction': state.get('fraction', 1.), 'vocalsFraction': full.get('fraction', 1.),
                       'mix': original.get('state', 'unknown'),
                       'strength': state.get('strength', state.get('fraction', 1.))}
                      for (pitch, state), full, original in zip(heard, vocals, mix) if full.get('state') == 'yes']
        row['conflict'] = bool(alternates)
        row['alternates'] = [{key: value for key, value in item.items() if key != 'strength'} for item in _collapse(alternates)]
    return rows


def _phrases(rows: list[dict]) -> list[list[dict]]:
    """Runs of conflict notes inside one breath, joined across a few shared notes."""
    runs, current, bridge, previous = [], [], [], None

    def close():
        nonlocal current, bridge
        if current:
            runs.append(current)
        current, bridge = [], []

    for row in rows:
        if (not row['timed'] or previous is None or not previous['timed']
                or row['start'] - previous['end'] >= LIMITS['breathGapSeconds']):
            close()
        previous = row
        if row['conflict']:
            current.extend(bridge + [row])
            bridge = []
        elif row['shared'] and current and len(bridge) < LIMITS['bridgeNotes']:
            bridge.append(row)
        else:
            close()
    close()
    return [run for run in runs
            if sum(row['conflict'] for row in run) >= LIMITS['minimumConflictNotes']
            and max(row['endBeat'] for row in run) - run[0]['startBeat'] >= LIMITS['minimumPhraseBeats']]


def detect_disputes(project: dict, evidence: dict | None = None, lines=None) -> tuple[dict | None, dict]:
    """Pure detector. Returns (canonical disputes or None when the test could not run, diagnostics).

    ``evidence`` is what the ownership abstention reads. ``lines(branch, start,
    end, midi, gate)`` answers ``{'state', 'fraction'}`` for the branches
    ``lead``, ``backing``, ``vocals`` and ``mix``; an optional ``lines.many``
    takes a list of pitches. Never edits ``project``.
    """
    evidence = evidence or {}
    diagnostics = {'version': VERSION, 'partId': PART_ID, 'modifiesScore': False, 'referenceNotesUsed': False,
                   'claimsMusicalCorrectness': False, 'claimsSingerIdentity': False,
                   'meaning': 'listed notes are duplicated in the KARA2 backing branch while the lead branch carries '
                              'a different concurrent pitch; which line is the lead is not established',
                   'limits': LIMITS, 'measurementLimits': ownership.LIMITS}
    part = next((p for p in project.get('parts') or [] if isinstance(p, dict) and p.get('id') == PART_ID), None)
    if part is None:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'no GAME lead part'}
    analysis = (project.get('source') or {}).get('analysis') or {}
    source = ((analysis.get('game') or {}).get('inference') or {}).get('sourceAudio')
    if isinstance(source, str) and source and Path(source.replace('\\', '/')).name != ownership.FORMAL_INPUT:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'GAME did not read the mixed vocal stem'}
    envelopes = evidence.get('envelopes') or {}
    if envelopes.get('lead') is None or envelopes.get('backing') is None or not float(envelopes.get('hop') or 0) > 0:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'no saved lead/backing branches'}
    rows = _rows(project, part, evidence, lines or ownership._no_lines)
    offset, spb = _time_map(project)
    duration = (project.get('originalAudio') or {}).get('duration')
    last = float(duration) if _finite(duration) and duration > 0 else float('inf')
    intervals, details = [], []
    for run in _phrases(rows):
        start_beat, end_beat = run[0]['startBeat'], max(row['endBeat'] for row in run)
        start, end = _clip(offset + start_beat * spb, 0., last), _clip(offset + end_beat * spb, 0., last)
        if end <= start:
            continue  # outside the playable recording: nothing to listen to
        conflicts = [row for row in run if row['conflict']]
        support: dict[int, float] = {}
        for row in conflicts:
            for alternate in row['alternates']:
                support[alternate['midi']] = support.get(alternate['midi'], 0.) + row['seconds']
        pitches = sorted(sorted(support, key=lambda pitch: (-support[pitch], pitch))[:LIMITS['maximumPitches']])
        interval = {
            'startBeat': round(start_beat, 4), 'endBeat': round(end_beat, 4),
            'startSeconds': round(start, 3), 'endSeconds': round(end, 3), 'reason': REASON,
            'noteIds': [row['id'] for row in run], 'leadBranchPitches': pitches,
            'evidence': [
                f"{len(conflicts)} 个记谱音在 KARA2 伴唱分支里有同音高的线，分离主唱分支里测不到这些音高。",
                f"同一时间主唱分支里另有持续音高（{'、'.join(_name(pitch) for pitch in pitches)}），在总人声里也能测到。",
                '两种读法指向不同的旋律线，谁是主唱未核实；未改谱，也未排除这些音。']}
        intervals.append(interval)
        details.append({'startBeat': interval['startBeat'], 'endBeat': interval['endBeat'], 'notes': [
            {'id': row['id'], 'midi': row['midi'], 'conflict': row['conflict'], 'unison': row['unison'],
             'marginDb': round(row['marginDb'], 2), 'readings': row['readings'], 'leadLine': row.get('leadLine'),
             'alternates': row['alternates']} for row in run]})
    disputed = {note for interval in intervals for note in interval['noteIds']}
    coverage = {'totalNotes': len(rows), 'sharedNotes': sum(row['shared'] for row in rows),
                'testedNotes': sum(row['tested'] for row in rows), 'conflictNotes': sum(row['conflict'] for row in rows),
                'disputedNotes': len(disputed)}
    diagnostics.update(status='complete', coverage=coverage, unisonNotes=sum(row['unison'] for row in rows),
                       conflictNotesNotListed=sum(row['conflict'] and row['id'] not in disputed for row in rows),
                       coverageMeaning='notes outside sharedNotes could not be assessed by this test; not listed is not accepted',
                       intervals=details)
    return {'version': VERSION, 'partId': PART_ID, 'intervals': intervals, 'coverage': coverage}, diagnostics


def attach_lead_identity_disputes(directory: Path, project: dict) -> dict:
    """Hook: write ``source.analysis.leadIdentityDisputes`` on a copy when the test ran.

    The field is replaced as a whole; it holds no listener decisions. Nothing
    else changes. When the test cannot run, or on any failure, the project is
    returned exactly as received. Cancellation is the one thing that propagates.
    """
    directory = Path(directory)
    try:
        if not all((directory / f'stem-{name}.wav').is_file() for name in ('lead', 'backing')):
            return project
        disputes, diagnostics = detect_disputes(project, ownership.load_ownership_evidence(directory),
                                                ownership.StemLines(directory))
        if disputes is None:
            return project
        try:
            atomic_json(directory / EVIDENCE_FILE, diagnostics)
        except (OSError, ValueError):
            logging.exception('Lead identity dispute diagnostics were not saved; the result itself is kept')
        result = copy.deepcopy(project)
        result['source'].setdefault('analysis', {})['leadIdentityDisputes'] = disputes
        return result
    except Cancelled:
        raise
    except Exception:  # noqa: BLE001 - optional warning layer
        logging.exception('Lead identity dispute test failed; score kept without it')
        return project
