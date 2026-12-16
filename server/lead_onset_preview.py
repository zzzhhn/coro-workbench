"""Optional measured onset playback over pre-existing GAME lead notes.

Call after the lead ownership and competition checks. Playback points use
seconds since the written note starts and cents relative to its written MIDI.
Only this analysis field belongs to the preview. It carries no score marks.
"""
from __future__ import annotations

from contextlib import ExitStack
import logging
import math
from pathlib import Path

import numpy as np
import soundfile as sf

from .lead_phrase_review import _arrays
from .storage import Cancelled, read_json
from .vocal_embellishment import preview_onsets

VERSION = 'lead-onset-preview-1'
PART_ID = 'game-vocals'
FIELD = 'leadOnsetPreview'


def _number(value):
    return isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value)


def _intersects(start, end, interval, start_key, end_key):
    left, right = interval.get(start_key), interval.get(end_key)
    return _number(left) and _number(right) and left < right and left < end - 1e-6 and right > start + 1e-6


def _protected(analysis, note, source_start, source_end):
    start = note['start']
    end = start + note['duration']
    cross=analysis.get('separatorConflictReview') or {}
    if cross.get('version')=='separator-conflict-1' and cross.get('status')=='checked':
        if any(a < source_end and b > source_start for a,b in cross.get('intervals',[])):
            return True
    for field in ('leadOwnership', 'leadIdentityDisputes'):
        record = analysis.get(field) or {}
        if record.get('partId') != PART_ID:
            continue
        for interval in record.get('intervals') or []:
            if (note['id'] in (interval.get('noteIds') or [])
                    or _intersects(start, end, interval, 'startBeat', 'endBeat')
                    or _intersects(source_start, source_end, interval, 'startSeconds', 'endSeconds')):
                return True
    return any(interval.get('partId') in (PART_ID, 'vocals')
               and _intersects(source_start, source_end, interval, 'startSeconds', 'endSeconds')
               for interval in analysis.get('uncertaintyIntervals') or [])


def _project_preview(project, timing, events, contour, boundary, owns_span, reattack_at):
    source = project.get('source') or {}
    if source.get('kind') != 'audio':
        return None
    analysis = source.get('analysis') or {}
    grid = analysis.get('rhythm') or {}
    bpm, offset = grid.get('bpm'), grid.get('offsetSeconds')
    tempo = project.get('tempo')
    if (not all(_number(value) for value in (bpm, offset, tempo))
            or min(bpm, tempo) <= 0 or abs(bpm - tempo) > .01):
        return None
    part = next((part for part in project.get('parts') or [] if part.get('id') == PART_ID), None)
    if not part or part.get('role') != 'lead':
        return None
    notes = part.get('notes') or []
    timed = {row['noteId']: row for row in timing}
    if len(timed) != len(timing) or len({note['id'] for note in notes}) != len(notes):
        return None
    linked = {note['tieTo'] for note in notes if note.get('tieTo')}
    for diagnostic in ('leadOwnership', 'leadIdentityDisputes'):
        record = analysis.get(diagnostic)
        if record is not None and (not isinstance(record, dict) or record.get('partId') != PART_ID
                or not isinstance(record.get('intervals'), list)):
            return None
    gestures = []
    for row in preview_onsets(notes, timing, events, contour, owns_span=owns_span,
                              reattack_at=reattack_at, boundary=boundary):
        note = row['newNote']
        at, duration = note.get('start'), note.get('duration')
        if (not _number(at) or not _number(duration) or at < 0 or duration <= 0
                or note.get('origin') != 'transcribed' or not _number(note.get('velocity')) or note['velocity'] <= 0
                or note['id'] in linked or any(note.get(key) for key in ('tieTo', 'graceBefore', 'ornament', 'articulation', 'fermata'))):
            continue
        score_start, score_end = offset + at * 60 / bpm, offset + (at + duration) * 60 / bpm
        stored = timed[note['id']]
        if any(not _number(stored.get(key)) or abs(stored[key] - expected) > 1e-5
               for key, expected in (('scoreStartSeconds', score_start), ('scoreEndSeconds', score_end))):
            continue
        if _protected(analysis, note, row['startSeconds'], row['endSeconds']) or _protected(
                analysis, note, score_start, score_end):
            continue
        curve = row['curve']
        start = curve[0][0]
        points = [{'seconds': round(time - start, 5), 'cents': round(100 * (pitch - note['midi']), 2)}
                  for time, pitch in curve]
        if points[-1]['seconds'] >= duration * 60 / tempo:
            continue
        points[-1]['cents'] = 0
        gestures.append({'noteId': note['id'], 'targetMidi': note['midi'], 'startBeat': at, 'durationBeats': duration,
                         'direction': 'up' if points[0]['cents'] < 0 else 'down', 'points': points})
    return {'version': VERSION, 'partId': PART_ID, 'gestures': gestures} if gestures else None


def _rms(stream, start, end):
    rate = stream.samplerate
    offset = max(0, round(start * rate))
    if offset >= stream.frames:
        return 0.
    stream.seek(offset)
    audio = stream.read(max(0, round(end * rate) - offset), dtype='float32', always_2d=True).mean(axis=1)
    return float(np.sqrt(np.mean(audio * audio, dtype=np.float64))) if len(audio) else 0.


def _evidence(directory, project):
    timing = read_json(directory / 'game/score-evidence.json')['details']['timing']
    raw = read_json(directory / 'game/raw.json')
    source_path = raw.get('sourceAudio')
    source = ((project['source'].get('analysis') or {}).get('game') or {}).get('inference', {}).get('sourceAudio')
    if (not isinstance(source_path, str) or Path(source_path).name != 'stem-vocals.wav'
            or (source is not None and source != source_path) or raw.get('referenceUsed')):
        return None
    events = [dict(event, id=f'game-{index}') for index, event in enumerate(raw['events'])]
    fields = ('time', 'f0', 'activation')
    contour = None
    for relative in ('multi-source-models/vocals-fcpe.npz', 'quality-models/vocals-fcpe.npz', 'game/vocals-fcpe.npz'):
        contour = _arrays(directory / relative, fields)
        if contour:
            break
    if not contour:
        return None
    boundary = _arrays(directory / 'game/syllable-boundary.npz', ('time', 'edge'))
    paths = [directory / f'stem-{name}.wav' for name in ('vocals', 'lead', 'backing')]
    if not all(path.is_file() and not path.is_symlink() for path in paths):
        return None
    with ExitStack() as stack:
        vocals, lead, backing = [stack.enter_context(sf.SoundFile(path)) for path in paths]
        if len({(stream.samplerate, stream.frames) for stream in (vocals, lead, backing)}) != 1:
            return None

        def owns_span(start, middle, end):
            for lower, upper in ((start, middle), (middle, end)):
                lead_rms, backing_rms = _rms(lead, lower, upper), _rms(backing, lower, upper)
                contrast = 20 * math.log10((lead_rms + 1e-7) / (backing_rms + 1e-7))
                if lead_rms < .001 or round(contrast, 2) < 6.:
                    return None
            return {'status': 'supported'}

        def attack_at(at):
            before = math.hypot(_rms(vocals, at - .06, at - .02), 1e-6)
            edge = math.hypot(_rms(vocals, at - .012, at + .012), 1e-6)
            after = math.hypot(_rms(vocals, at + .02, at + .06), 1e-6)
            return edge < max(before, after) * .5 or after > max(before, 1e-6) * 1.8

        return _project_preview(project, timing, events, contour, boundary, owns_span, attack_at)


def attach_lead_onset_preview(directory: Path, project: dict) -> dict:
    """Attach the optional preview, discarding any stale recording measurement."""
    source = project.get('source') or {}
    analysis = source.get('analysis') or {}
    preview = None
    if source.get('kind') == 'audio':
        try:
            preview = _evidence(Path(directory), project)
        except Cancelled:
            raise
        except (FileNotFoundError, StopIteration):
            pass
        except Exception:  # noqa: BLE001 - this optional evidence cannot block upload
            logging.exception('Lead onset preview unavailable')
    if (preview is None and FIELD not in analysis) or (preview is not None and preview == analysis.get(FIELD)):
        return project
    updated = {**analysis}
    if preview is None:
        updated.pop(FIELD, None)
    else:
        updated[FIELD] = preview
    return {**project, 'source': {**source, 'analysis': updated}}
