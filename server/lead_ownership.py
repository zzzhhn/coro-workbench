"""High-evidence abstention on who sings a written lead phrase (GAME upload).

The formal lead line is transcribed from the mixed vocal stem, so where a
group, a double or a backing singer carries the stem, GAME writes that voice
down as "the lead". This reads the saved KARA2 lead/backing branches of the
same stem and lists the phrases whose written notes are located in the backing
branch and not in the lead branch. Those phrases are not proven Solo.

It is an abstention, not a correction. A listed phrase means "the evidence says
this line comes from the backing branch"; it does not say the notes are wrong,
what the lead sings instead, or that a lead exists there. KARA2 branches are
separator hypotheses, not singer identity. No note, part, stem or score value
is changed or removed, and no reference score is consulted. Everything that is
not listed stays what it was: at most a ``voice-identity`` warning.

A note is "core" only on owner-qualified evidence, never on loudness alone:
the backing branch must be much louder AND carry the written pitch (harmonic
line, a GAME event transcribed from the backing stem alone, the FCPE contour
of the backing stem), while the lead branch must not carry it. A phrase is
held only when several core notes agree inside one breath.

Contract (``project.source.analysis.leadOwnership``, present only when at
least one interval exists): ``{version, partId, intervals: [{startBeat,
endBeat, reason: 'backing-dominant' | 'competing-voices', noteIds}]}``.
The workbench may add ``listener-rejected`` intervals to the same list. Those
are explicit listener decisions: a rerun recalculates the automatic intervals
and keeps every listener interval verbatim.
"""
from __future__ import annotations

import copy
import logging
import math
from pathlib import Path

import numpy as np

from .lead_phrase_review import _arrays, _contour, _finite, _rms, load_evidence
from .lead_recovery import VERSION as RECOVERY_VERSION
from .storage import Cancelled, atomic_json, read_json

VERSION = 'lead-ownership-1'
PART_ID = 'game-vocals'
REASONS = ('backing-dominant', 'competing-voices')
LISTENER_REASON = 'listener-rejected'  # written only by an explicit listener action in the workbench
EVIDENCE_FILE = 'lead-ownership-evidence.json'
FORMAL_INPUT = 'stem-vocals.wav'

# Frozen before any candidate interval was computed (2026-12-10 preregistration).
# Every level, pitch, breath and spectral limit already existed in the lead
# phrase review or the A/B evidence script; only the last three are new. They
# are heuristics, not validated against a singer-labelled reference.
LIMITS = {
    'suspectMarginDb': 10., 'dominantMarginDb': 20., 'pitchToleranceSemitones': .6,
    'breathGapSeconds': .4, 'bridgeNotes': 2, 'minimumPhraseBeats': 2.,
    'frameSeconds': .08, 'hopSeconds': .02, 'lineDb': 7., 'tuningSemitones': .5,
    'presentFraction': .5, 'absentFraction': .2, 'minimumFrames': 4,
    'gateFractionOfReference': .1, 'gateAbsoluteRms': 1e-4, 'referenceQuantile': .8,
    'minimumVoicedFrames': 8, 'minimumVoicedFraction': .35, 'contourOnPitchFraction': .6,
    'minimumCoreNotes': 3, 'minimumCoreShare': 2 / 3, 'transcriptionCover': .5,
}


def _line_states(mono: np.ndarray, rate: int, origin: float, start: float, end: float, midis, gate: float) -> list[dict]:
    """For each pitch: the share of the span's frames that carry it as a clear harmonic line."""
    midis = list(midis)
    length, step = round(rate * LIMITS['frameSeconds']), round(rate * LIMITS['hopSeconds'])
    count = 1 + (len(mono) - length) // step if len(mono) >= length else 0
    centers = origin + (np.arange(count) * step + length / 2) / rate
    chosen = np.flatnonzero((centers >= start + LIMITS['hopSeconds']) & (centers <= end - LIMITS['hopSeconds']))
    if len(chosen) < LIMITS['minimumFrames']:
        return [{'state': 'unknown', 'frames': int(len(chosen))} for _ in midis]
    frames = np.stack([mono[i * step:i * step + length] for i in chosen])
    size = 1 << (4 * length - 1).bit_length()
    bins = np.fft.rfftfreq(size, d=1 / rate)
    spectra = np.abs(np.fft.rfft(frames * (np.hanning(length) * (2 / length)), n=size, axis=1))
    loud = np.sqrt(np.mean(frames * frames, axis=1)) >= gate
    tuning = np.linspace(-LIMITS['tuningSemitones'], LIMITS['tuningSemitones'], 11)
    results = []
    for midi in midis:
        nominal = 440 * 2 ** ((midi - 69) / 12)
        if 4 * nominal * 1.03 + 47 >= rate / 2:
            results.append({'state': 'unknown', 'reason': 'pitch above the measurable band'})
            continue
        hz = nominal * 2 ** (tuning[:, None] / 12) * np.arange(1, 5)
        offset = min(nominal * .22, 47.)
        present, strength = 0, 0.
        for spectrum in spectra[loud]:
            grid = np.interp(hz, bins, spectrum)
            salience = np.sqrt(grid).sum(axis=1)
            best = int(np.argmax(salience))
            strength += float(salience[best])
            shoulder = np.maximum(np.interp(hz[best] - offset, bins, spectrum), np.interp(hz[best] + offset, bins, spectrum))
            clear = 20 * np.log10(np.maximum(grid[best], 1e-9) / np.maximum(shoulder, 1e-9)) >= LIMITS['lineDb']
            # A fundamental plus one more partial: a single peak is not a sung pitch.
            present += bool(clear[0] and (clear[1] or clear[2]))
        fraction = present / len(chosen)
        state = 'yes' if fraction >= LIMITS['presentFraction'] else 'no' if fraction <= LIMITS['absentFraction'] else 'unknown'
        # ``strength`` (mean harmonic-sum salience) only ranks neighbouring pitches in reports; no gate reads it.
        results.append({'state': state, 'fraction': round(fraction, 3), 'frames': int(len(chosen)),
                        'strength': round(strength / len(chosen), 6)})
    return results


def _line_state(mono: np.ndarray, rate: int, origin: float, start: float, end: float, midi: int, gate: float) -> dict:
    return _line_states(mono, rate, origin, start, end, [midi], gate)[0]


class StemLines:
    """Harmonic-line reader over the saved stems of one job. Reads only the asked span."""

    FILES = {'lead': 'stem-lead.wav', 'backing': 'stem-backing.wav', 'vocals': 'stem-vocals.wav', 'mix': 'original.wav'}

    def __init__(self, directory: Path):
        self.paths = {name: Path(directory) / file for name, file in self.FILES.items()}

    def many(self, branch: str, start: float, end: float, midis, gate: float) -> list[dict]:
        import soundfile as sf
        midis = list(midis)
        path = self.paths[branch]
        try:
            if not path.is_file() or path.is_symlink():
                return [{'state': 'unknown', 'reason': 'no audio'} for _ in midis]
            with sf.SoundFile(path) as audio:
                rate = audio.samplerate
                first = max(0, round((start - LIMITS['frameSeconds']) * rate))
                audio.seek(min(first, audio.frames))
                count = max(0, round((end + LIMITS['frameSeconds']) * rate) - first)
                mono = audio.read(count, dtype='float32', always_2d=True).mean(axis=1)
        except Exception:  # noqa: BLE001 - unreadable audio is missing evidence, never a finding
            return [{'state': 'unknown', 'reason': 'unreadable audio'} for _ in midis]
        return _line_states(mono, rate, first / rate, start, end, midis, gate)

    def __call__(self, branch: str, start: float, end: float, midi: int, gate: float) -> dict:
        return self.many(branch, start, end, [midi], gate)[0]


def _no_lines(branch, start, end, midi, gate) -> dict:
    return {'state': 'unknown', 'reason': 'no audio'}


def _on_pitch(contour: dict | None, start: float, end: float, midi: int) -> bool:
    """Does this FCPE contour sit on ``midi`` at absolute pitch over the span?"""
    if contour is None:
        return False
    left, right = np.searchsorted(contour['time'], [start, end], side='left')
    frames = int(right - left)
    pitched = contour['midi'][left:right][contour['voiced'][left:right]]
    if (frames <= 0 or len(pitched) < LIMITS['minimumVoicedFrames']
            or len(pitched) < LIMITS['minimumVoicedFraction'] * frames):
        return False
    on = np.mean(np.abs(pitched - midi) <= LIMITS['pitchToleranceSemitones'])
    return bool(on >= LIMITS['contourOnPitchFraction'])


def _transcribed(events: list[dict], start: float, end: float, midi: int) -> bool:
    """Did GAME, reading the backing stem alone, write this pitch over most of the span?"""
    covered = 0.
    for event in events:
        pitch = event['midiFloat'] if _finite(event.get('midiFloat')) else event['midi']
        if abs(pitch - midi) <= LIMITS['pitchToleranceSemitones']:
            covered += max(0., min(event['end'], end) - max(event['start'], start))
    return covered >= LIMITS['transcriptionCover'] * (end - start)


def _measure(project: dict, part: dict, evidence: dict) -> tuple[list[dict], dict]:
    """Written lead notes with their sung span and branch levels, plus the shared
    measuring context (loudness gate of a harmonic line, backing events and contour)."""
    timing = {row.get('noteId'): row for row in evidence.get('timing') or [] if isinstance(row, dict)}
    envelopes = evidence.get('envelopes') or {}
    hop = float(envelopes.get('hop') or 0)
    lead, backing, vocals = (envelopes.get(key) for key in ('lead', 'backing', 'vocals'))
    contour = _contour(evidence.get('backingContour'))
    events = [event for event in evidence.get('backingEvents') or [] if isinstance(event, dict)
              and all(_finite(event.get(key)) for key in ('start', 'end', 'midi')) and event['end'] > event['start']]
    rows = []
    for note in sorted((n for n in part.get('notes') or [] if isinstance(n, dict) and isinstance(n.get('id'), str)
                        and _finite(n.get('midi')) and _finite(n.get('start')) and _finite(n.get('duration'))
                        and n['duration'] > 0 and n['start'] >= 0), key=lambda n: (n['start'], n['midi'])):
        record = timing.get(note['id']) or {}
        start, end = record.get('sourceStartSeconds'), record.get('sourceEndSeconds')
        timed = _finite(start) and _finite(end) and end > start
        rows.append({'id': note['id'], 'midi': int(round(note['midi'])), 'startBeat': float(note['start']),
                     'endBeat': float(note['start'] + note['duration']), 'timed': bool(timed),
                     'start': float(start) if timed else None, 'end': float(end) if timed else None,
                     'state': 'spoken' if note.get('vocalDelivery') == 'spoken' else 'none'})
    # Spoken MIDI is a reversible editor proposal, never a sung target.
    # Keep the row (it breaks a phrase), but neither test its pitch against
    # the backing track nor let it set the energy gate for the sung notes.
    timed = [row for row in rows if row['timed'] and row['state'] != 'spoken']
    # The loudness gate of a harmonic line: relative to how loud this song's sung notes are.
    reference = 0.
    if hop > 0 and timed and (vocals is not None or (lead is not None and backing is not None)):
        size = min(len(a) for a in (vocals, lead, backing) if a is not None)
        whole = (np.asarray(vocals[:size], dtype=float) if vocals is not None
                 else np.sqrt(np.asarray(lead[:size], dtype=float) ** 2 + np.asarray(backing[:size], dtype=float) ** 2))
        sung = np.concatenate([whole[max(0, int(row['start'] / hop)):max(0, int(math.ceil(row['end'] / hop)))] for row in timed])
        reference = float(np.quantile(sung, LIMITS['referenceQuantile'])) if len(sung) else 0.
    gate = max(LIMITS['gateAbsoluteRms'], LIMITS['gateFractionOfReference'] * reference)
    for row in timed:
        lead_level, backing_level = _rms(lead, hop, row['start'], row['end']), _rms(backing, hop, row['start'], row['end'])
        if lead_level is None or backing_level is None:
            continue
        row.update(leadRms=lead_level, backingRms=backing_level, seconds=row['end'] - row['start'],
                   marginDb=20 * math.log10((backing_level + 1e-7) / (lead_level + 1e-7)))
    return rows, {'gate': gate, 'events': events, 'contour': contour}


def _backing_readings(row: dict, context: dict, lines) -> tuple[dict, dict]:
    """Three independent readings of the backing branch at the written pitch."""
    backing_line = lines('backing', row['start'], row['end'], row['midi'], context['gate'])
    return backing_line, {'backingLine': backing_line.get('state') == 'yes',
                          'backingTranscription': _transcribed(context['events'], row['start'], row['end'], row['midi']),
                          'backingContour': _on_pitch(context['contour'], row['start'], row['end'], row['midi'])}


def _recovered(project, part, evidence):
    """A stale ID, edit or different clock must never relax a hold."""
    audit = evidence.get('phraseRecovery') or {}
    quality = (project.get('source', {}).get('analysis') or {}).get('quality') or {}
    if (quality.get('leadRecoveryVersion') != RECOVERY_VERSION or audit.get('version') != RECOVERY_VERSION
            or audit.get('referenceNotesUsed') is not False):
        return set()
    notes = {n['id']: n for n in part['notes']}
    clocks = {r['noteId']: r for r in evidence['timing']}
    verified = set()
    for event in audit.get('events', []):
        key = event['noteId']
        note, clock = notes.get(key), clocks.get(key)
        if (not note or not clock or note.get('origin') != 'transcribed' or note.get('vocalDelivery') == 'spoken'
                or note['midi'] != event['midi'] or note['start'] != event['startBeat']
                or note['start'] + note['duration'] != event['endBeat'] or clock.get('fallback') is not False
                or clock['sourceStartSeconds'] != event['startSeconds'] or clock['sourceEndSeconds'] != event['endSeconds']
                or not event['sourceIds'] or clock['sourceIds'] != event['sourceIds']):
            return set()
        verified.add(key)
    return verified if len(verified) == quality.get('leadRecoveredNotes') else set()


def _rows(project: dict, part: dict, evidence: dict, lines) -> list[dict]:
    """One row of owner measurements per written lead note that has saved GAME timing."""
    rows, context = _measure(project, part, evidence)
    recovered = _recovered(project, part, evidence)
    for row in rows:
        if row['id'] in recovered:
            row['state'] = 'phrase-return'
            continue
        if 'marginDb' not in row or row['marginDb'] < LIMITS['suspectMarginDb']:
            continue  # an audible lead branch: never listed, whatever the pitch evidence says
        lead_line = lines('lead', row['start'], row['end'], row['midi'], context['gate'])
        backing_line, owner = _backing_readings(row, context, lines)
        row.update(leadLine=lead_line, backingLine=backing_line, owner=owner)
        if lead_line.get('state') == 'yes':
            continue  # the lead branch also carries this pitch: ownership is open, not disproven
        row['state'] = 'suspect'
        count = sum(owner.values())
        if ((row['marginDb'] >= LIMITS['dominantMarginDb'] and count >= 1)
                or (count >= 2 and lead_line.get('state') == 'no')):
            row['state'] = 'core'
    return rows


def _phrases(rows: list[dict]) -> list[list[dict]]:
    """Runs of core notes inside one breath, joined across a few level-suspect notes."""
    runs, current, bridge = [], [], []
    previous = None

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
        if row['state'] == 'core':
            current.extend(bridge + [row])
            bridge = []
        elif row['state'] == 'suspect' and current and len(bridge) < LIMITS['bridgeNotes']:
            bridge.append(row)
        else:
            close()
    close()
    held = []
    for run in runs:
        cores = [row for row in run if row['state'] == 'core']
        beats = max(row['endBeat'] for row in run) - run[0]['startBeat']
        share = sum(row['seconds'] for row in cores) / sum(row['seconds'] for row in run)
        if (len(cores) >= LIMITS['minimumCoreNotes'] and beats >= LIMITS['minimumPhraseBeats']
                and share >= LIMITS['minimumCoreShare']):
            held.append(run)
    return held


def detect_ownership(project: dict, evidence: dict | None = None, lines=None) -> tuple[dict | None, dict]:
    """Pure detector. Returns (canonical ownership or None, diagnostics); never edits ``project``.

    ``evidence`` keys, all optional: ``timing`` (GAME score evidence),
    ``envelopes`` (``hop`` plus ``lead``/``backing``/``vocals`` RMS arrays),
    ``backingEvents`` (GAME events of the backing stem, in seconds) and
    ``backingContour`` (``time``/``f0``/``activation``). ``lines(branch, start,
    end, midi, gate)`` returns ``{'state': 'yes' | 'no' | 'unknown'}`` for the
    written pitch as a harmonic line of that branch. Missing evidence only
    removes its own support, so less evidence can never list more.
    """
    evidence = evidence or {}
    diagnostics = {'version': VERSION, 'partId': PART_ID, 'modifiesScore': False, 'referenceNotesUsed': False,
                   'claimsMusicalCorrectness': False,
                   'meaning': 'listed notes are located in the KARA2 backing branch and not in the lead branch; '
                              'singer identity, the true lead line and note correctness are not established',
                   'limits': LIMITS}
    part = next((p for p in project.get('parts') or [] if isinstance(p, dict) and p.get('id') == PART_ID), None)
    if part is None:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'no GAME lead part'}
    analysis = (project.get('source') or {}).get('analysis') or {}
    source = ((analysis.get('game') or {}).get('inference') or {}).get('sourceAudio')
    if isinstance(source, str) and source and Path(source.replace('\\', '/')).name != FORMAL_INPUT:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'GAME did not read the mixed vocal stem'}
    envelopes = evidence.get('envelopes') or {}
    if envelopes.get('lead') is None or envelopes.get('backing') is None or not float(envelopes.get('hop') or 0) > 0:
        return None, {**diagnostics, 'status': 'skipped', 'reason': 'no saved lead/backing branches'}
    rows = _rows(project, part, evidence, lines or _no_lines)
    intervals, details = [], []
    for run in _phrases(rows):
        lead_power = sum(row['leadRms'] ** 2 * row['seconds'] for row in run)
        backing_power = sum(row['backingRms'] ** 2 * row['seconds'] for row in run)
        pooled = 10 * math.log10((backing_power + 1e-14) / (lead_power + 1e-14))
        interval = {'startBeat': round(run[0]['startBeat'], 4), 'endBeat': round(max(row['endBeat'] for row in run), 4),
                    'reason': REASONS[0] if pooled >= LIMITS['dominantMarginDb'] else REASONS[1],
                    'noteIds': [row['id'] for row in run]}
        intervals.append(interval)
        details.append({**interval, 'pooledMarginDb': round(pooled, 2),
                        'startSeconds': round(run[0]['start'], 3), 'endSeconds': round(max(row['end'] for row in run), 3),
                        'notes': [{'id': row['id'], 'midi': row['midi'], 'state': row['state'],
                                   'marginDb': round(row['marginDb'], 2), 'owner': row['owner'],
                                   'leadLine': row['leadLine'], 'backingLine': row['backingLine']} for row in run]})
    measured = [row for row in rows if 'marginDb' in row]
    held = {note for interval in intervals for note in interval['noteIds']}
    diagnostics.update(
        status='complete',
        availableEvidence={'gameTiming': any(row['timed'] for row in rows), 'backingEvents': bool(evidence.get('backingEvents')),
                           'backingContour': _contour(evidence.get('backingContour')) is not None,
                           'harmonicLines': lines is not None},
        coverage={'totalNotes': len(rows), 'measuredNotes': len(measured),
                  'levelSuspectNotes': sum('owner' in row for row in rows),
                  'coreNotes': sum(row['state'] == 'core' for row in rows), 'heldNotes': len(held),
                  'coreNotesNotHeld': sum(row['state'] == 'core' and row['id'] not in held for row in rows),
                  'heldBeats': round(sum(i['endBeat'] - i['startBeat'] for i in intervals), 4)},
        intervals=details)
    if evidence.get('phraseRecovery'):
        diagnostics['coverage']['recoveredNotes'] = sum(row['state'] == 'phrase-return' for row in rows)
    if not intervals:
        return None, diagnostics
    return {'version': VERSION, 'partId': PART_ID, 'intervals': intervals}, diagnostics


def load_ownership_evidence(directory: Path) -> dict:
    """Read what this job saved. Read-only; every piece is optional."""
    directory = Path(directory)
    evidence = load_evidence(directory)
    try:
        evidence['backingEvents'] = read_json(directory / 'backing/raw.json')['events']
    except (OSError, ValueError, KeyError, TypeError):
        pass
    if evidence.get('backingContour') is None:
        evidence['backingContour'] = _arrays(directory / 'backing/vocals-fcpe.npz', ('time', 'f0', 'activation'))
    return evidence


def _listener_intervals(project: dict) -> list | None:
    """Explicit listener decisions already saved on the project, verbatim.

    ``None`` means the saved object is not one this version understands; it is
    then left exactly as it is rather than rewritten around.
    """
    existing = ((project.get('source') or {}).get('analysis') or {}).get('leadOwnership')
    if existing is None:
        return []
    if (not isinstance(existing, dict) or existing.get('version') != VERSION or existing.get('partId') != PART_ID
            or not isinstance(existing.get('intervals'), list)):
        return None
    return [copy.deepcopy(interval) for interval in existing['intervals']
            if isinstance(interval, dict) and interval.get('reason') not in REASONS]


def attach_lead_ownership(directory: Path, project: dict) -> dict:
    """Hook: write the automatic intervals of ``source.analysis.leadOwnership`` on a copy.

    Only the automatic intervals are recalculated. Every ``listener-rejected``
    interval already on the project is kept verbatim after them; the detector
    never emits or removes a listener decision. Nothing else changes. When
    nothing changes, or on any failure, the project is returned exactly as
    received. Cancellation is the one thing that propagates.
    """
    directory = Path(directory)
    try:
        if not all((directory / f'stem-{name}.wav').is_file() for name in ('lead', 'backing')):
            return project
        kept = _listener_intervals(project)
        if kept is None:
            logging.warning('Saved lead ownership is not readable by this version; left untouched')
            return project
        ownership, diagnostics = detect_ownership(project, load_ownership_evidence(directory), StemLines(directory))
        if diagnostics.get('status') != 'complete':
            return project  # the detector could not run: nothing that was saved is recalculated
        try:
            atomic_json(directory / EVIDENCE_FILE, diagnostics)
        except (OSError, ValueError):
            logging.exception('Lead ownership diagnostics were not saved; the result itself is kept')
        intervals = (ownership['intervals'] if ownership else []) + kept
        analysis = (project.get('source') or {}).get('analysis') or {}
        if not intervals and 'leadOwnership' not in analysis:
            return project
        result = copy.deepcopy(project)
        target = result['source'].setdefault('analysis', {})
        if intervals:
            target['leadOwnership'] = {'version': VERSION, 'partId': PART_ID, 'intervals': intervals}
        else:
            del target['leadOwnership']  # only stale automatic intervals were saved
        return result
    except Cancelled:
        raise
    except Exception:  # noqa: BLE001 - optional abstention layer
        logging.exception('Lead ownership check failed; score kept without it')
        return project
