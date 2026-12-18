"""Warning-only review of risky lead-melody phrases after a GAME upload.

The lead line is final before this runs. Saved evidence of the same job is read
back (GAME raw events and score timing, the full-length FCPE contour of the
vocal stem and, when present, the KARA2 lead/backing branches, SOFA's text-free
boundary posterior and the written chords) and the phrases where that evidence
disagrees with the written melody are listed. Nothing is repaired: notes,
chords and every other part stay byte-identical, no confidence is assigned and
no reference score is consulted. Agreement between models is not ground truth,
so a listed phrase means "listen here first", never "this is wrong".

Every input is optional. A missing file removes only its own checks and the
coverage count says how many notes an independent pitch contour could inspect.

Contract (``project.source.analysis.leadPhraseReview``):
``{version, partId, phrases: [{id, startBeat, endBeat, startSeconds,
endSeconds, reasonCodes, evidence}], coverage: {inspectedNotes, totalNotes}}``.
Beats are score beats. Seconds are on the original recording, using the same
offset/tempo mapping as playback. ``phrases`` is ordered by review priority;
ids number the phrases chronologically.
"""
from __future__ import annotations

import copy
import logging
import math
from pathlib import Path

import numpy as np

from .storage import JOB_ID, Cancelled, atomic_json, read_json

VERSION = 'lead-phrases-1'
PART_ID = 'game-vocals'
REASON_CODES = ('voice-identity', 'octave', 'unstable-target', 'reattack', 'timing', 'insufficient-evidence')
EVIDENCE_FILE = 'lead-phrase-evidence.json'
STAGE = 'lead-phrase-review'
MAX_PHRASES = 8
MAX_ARRAY_BYTES = 64 * 1024 * 1024

# Heuristic limits, not validated against listening or a reference score.
# The voiced-frame rule (activation .5, 8 frames / 35 %) and the .4 s breath
# follow the existing singing evidence; the rest were set while inspecting the
# evidence distributions of two real uploads, so those two are not a held-out test.
THRESHOLDS = {
    'voicedActivation': .5, 'minimumVoicedFrames': 8, 'minimumVoicedFraction': .35,
    'breathGapSeconds': .4, 'breathGapBeats': .75,
    'octaveToleranceSemitones': 1., 'targetDisagreementSemitones': 1.5,
    'roundingAmbiguitySemitones': .4, 'contourSpreadSemitones': 4., 'contourSpreadMinimumSeconds': .3,
    'backingDominanceDb': 10., 'audibleRms': .001, 'backingContourAgreementSemitones': .6,
    'reattackMinimumSeconds': .45, 'reattackDipRatio': .5, 'reattackCalibrationNotes': 20,
    'weakBoundaryRatio': .5, 'flatEnergyRatio': .7,
    'onsetShiftSeconds': .07, 'onsetShiftBeats': .15, 'durationRatio': 2., 'durationDifferenceBeats': .5,
    'unverifiedMinimumSeconds': .2, 'chordConfidence': .6,
    'minimumReasonWeight': .4, 'clusterBridgeNotes': 2, 'maximumPhraseBeats': 8., 'minimumPhraseBeats': 2., 'minimumPhrasePriority': .5,
}


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _clip(value: float, low: float = 0., high: float = 1.) -> float:
    return float(min(high, max(low, value)))


def _contour(contour: dict | None) -> dict | None:
    """Voiced MIDI contour; anything malformed counts as no contour."""
    if not contour:
        return None
    try:
        time, f0, activation = (np.asarray(contour[k], dtype=float) for k in ('time', 'f0', 'activation'))
    except (KeyError, TypeError, ValueError):
        return None
    if (time.ndim != 1 or len(time) < 2 or f0.shape != time.shape or activation.shape != time.shape
            or not np.isfinite(time).all() or np.any(np.diff(time) <= 0)):
        return None
    voiced = np.isfinite(f0) & (f0 > 0) & np.isfinite(activation) & (activation >= THRESHOLDS['voicedActivation'])
    midi = np.full(time.shape, np.nan)
    midi[voiced] = 69 + 12 * np.log2(f0[voiced] / 440)
    return {'time': time, 'midi': midi, 'voiced': voiced}


def _pitch_span(contour: dict | None, start: float, end: float) -> dict | None:
    if contour is None:
        return None
    left, right = np.searchsorted(contour['time'], [start, end], side='left')
    frames = int(right - left)
    if frames <= 0:
        return None
    pitched = contour['midi'][left:right][contour['voiced'][left:right]]
    usable = (len(pitched) >= THRESHOLDS['minimumVoicedFrames']
              and len(pitched) >= THRESHOLDS['minimumVoicedFraction'] * frames)
    result = {'frames': frames, 'voicedFraction': len(pitched) / frames, 'usable': bool(usable)}
    if usable:
        median = float(np.median(pitched))
        # An octave flip inside the note is the octave question, not a glide.
        folded = median + (pitched - median + 6) % 12 - 6
        low, high = np.percentile(folded, [10, 90])
        result.update(median=median, spread=float(high - low))
    return result


def _rms(envelope: np.ndarray | None, hop: float, start: float, end: float) -> float | None:
    if envelope is None or hop <= 0:
        return None
    left, right = max(0, int(start / hop)), max(0, int(math.ceil(end / hop)))
    values = envelope[left:right]
    return float(np.sqrt(np.mean(values * values))) if len(values) else None


def _window(times: np.ndarray, values: np.ndarray, start: float, end: float) -> np.ndarray:
    left, right = np.searchsorted(times, [start, end], side='left')
    return values[left:right]


def _dip(envelope: np.ndarray, hop: float, at: float) -> float | None:
    """Lowest level at ``at`` relative to the quieter neighbouring peak (1 = no dip)."""
    def piece(a, b):
        return envelope[max(0, int(round(a / hop))):max(0, int(round(b / hop)))]
    centre, before, after = piece(at - .04, at + .04), piece(at - .16, at - .04), piece(at + .04, at + .16)
    if not len(centre) or not len(before) or not len(after):
        return None
    reference = min(float(before.max()), float(after.max()))
    return float(centre.min()) / reference if reference > 1e-7 else None


def _time_map(project: dict) -> tuple[float, float]:
    """(offset seconds, seconds per beat) exactly as the player maps score beats."""
    audio = project.get('originalAudio') or {}
    rhythm = ((project.get('source') or {}).get('analysis') or {}).get('rhythm') or {}
    tempo = next((v for v in (audio.get('tempo'), rhythm.get('bpm'), project.get('tempo')) if _finite(v) and v > 0), 120.)
    offset = next((v for v in (audio.get('offsetSeconds'), rhythm.get('offsetSeconds')) if _finite(v)), 0.)
    return float(offset), 60 / float(tempo)


def _chord_at(chords: list, beat: float) -> dict | None:
    for chord in chords or []:
        try:
            if (chord['start'] <= beat < chord['start'] + chord['duration'] and chord.get('pitches')
                    and _finite(chord.get('confidence')) and chord['confidence'] >= THRESHOLDS['chordConfidence']):
                return chord
        except (KeyError, TypeError):
            continue
    return None


def _measure_notes(project: dict, part: dict, evidence: dict) -> tuple[list[dict], dict]:
    """One row of raw measurements and reason findings per pitched lead note."""
    offset, spb = _time_map(project)
    timing = {row.get('noteId'): row for row in evidence.get('timing') or [] if isinstance(row, dict)}
    events = {event.get('id'): event for event in evidence.get('events') or [] if isinstance(event, dict)}
    seam_ids = {seam.get(key) for seam in evidence.get('chunkSeams') or [] if isinstance(seam, dict)
                for key in ('eventId', 'nextEventId')}
    contour, backing_contour = _contour(evidence.get('contour')), _contour(evidence.get('backingContour'))
    envelopes = evidence.get('envelopes') or {}
    hop = float(envelopes.get('hop') or 0)
    lead_env, backing_env, vocal_env = (envelopes.get(k) for k in ('lead', 'backing', 'vocals'))
    boundary = evidence.get('boundary')
    if boundary is not None:
        try:
            edge_time, edge = np.asarray(boundary['time'], dtype=float), np.asarray(boundary['edge'], dtype=float)
            if edge_time.ndim != 1 or edge.shape != edge_time.shape or len(edge_time) < 2 or not np.isfinite(edge_time).all():
                raise ValueError
            order = np.argsort(edge_time, kind='stable')  # Older saved probes concatenated overlapping contexts.
            edge_time, edge = edge_time[order], np.nan_to_num(edge[order])
        except (KeyError, TypeError, ValueError):
            boundary = None
    beats = (((project.get('source') or {}).get('analysis') or {}).get('rhythm') or {}).get('beatTimesSeconds')
    beats = np.asarray(beats, dtype=float) if isinstance(beats, list) and beats and all(_finite(b) for b in beats) else None

    rows = []
    notes = sorted((n for n in part.get('notes') or [] if isinstance(n, dict) and _finite(n.get('midi'))
                    and _finite(n.get('start')) and _finite(n.get('duration')) and n['duration'] > 0),
                   key=lambda n: (n['start'], n['midi']))
    for note in notes:
        record = timing.get(note.get('id')) or {}
        source = (record.get('sourceStartSeconds'), record.get('sourceEndSeconds'))
        has_source = all(_finite(v) for v in source) and source[1] > source[0]
        start_seconds, end_seconds = offset + note['start'] * spb, offset + (note['start'] + note['duration']) * spb
        rows.append({'id': note.get('id'), 'midi': int(round(note['midi'])), 'startBeat': float(note['start']),
                     'endBeat': float(note['start'] + note['duration']), 'scoreStart': start_seconds, 'scoreEnd': end_seconds,
                     # Without saved GAME timing the written span is the only place to listen.
                     'start': float(source[0]) if has_source else start_seconds,
                     'end': float(source[1]) if has_source else end_seconds,
                     'hasSource': has_source, 'record': record, 'findings': [], 'inspected': False})

    onset_peaks = []
    if boundary is not None:
        for row in rows:
            peak = _window(edge_time, edge, row['start'] - .05, row['start'] + .05) if row['hasSource'] else []
            row['onsetEdge'] = float(np.max(peak)) if len(peak) else None
            if row['onsetEdge'] is not None:
                onset_peaks.append(row['onsetEdge'])
    typical_onset = float(np.median(onset_peaks)) if len(onset_peaks) >= THRESHOLDS['reattackCalibrationNotes'] else None

    def add(row, code, weight, kind, **measured):
        row['findings'].append({'code': code, 'weight': round(float(weight), 4), 'kind': kind,
                                **{k: (round(float(v), 4) if _finite(v) else v) for k, v in measured.items()}})

    for index, row in enumerate(rows):
        length = row['end'] - row['start']
        long_note = _clip(length / .3, .5, 1.)
        span = _pitch_span(contour, row['start'], row['end'])
        difference = None
        if span and span['usable']:
            row['inspected'] = True
            difference = span['median'] - row['midi']
            octaves = round(difference / 12)
            residual = difference - 12 * octaves
            sources = [events[i] for i in record_ids(row) if i in events]
            raw_pitch = sources[0].get('midiFloat') if len(sources) == 1 else None
            if octaves and abs(residual) <= THRESHOLDS['octaveToleranceSemitones']:
                # FCPE is known to halve a high sung fundamental, so a contour one
                # octave below the written note is weaker evidence than one above.
                add(row, 'octave', long_note * (1. if octaves > 0 else .7), 'contour-octave', semitones=difference,
                    voicedFraction=span['voicedFraction'])
            elif abs(difference) > THRESHOLDS['targetDisagreementSemitones']:
                weight, extra = .8 * long_note, {}
                alternative = int(round(span['median']))
                chord = _chord_at(project.get('chords'), row['startBeat'])
                if chord:
                    classes = {int(p) % 12 for p in chord['pitches'] if _finite(p)}
                    written, heard = row['midi'] % 12 in classes, alternative % 12 in classes
                    if heard != written:
                        # Harmony only orders the queue; it never decides a pitch.
                        weight *= 1.25 if heard else .8
                        extra = {'chord': str(chord.get('symbol', ''))[:24], 'chordSupports': 'contour' if heard else 'written'}
                add(row, 'unstable-target', weight, 'contour-disagreement', semitones=difference,
                    contourMidi=alternative, voicedFraction=span['voicedFraction'], **extra)
            elif (_finite(raw_pitch) and abs(raw_pitch - row['midi']) >= THRESHOLDS['roundingAmbiguitySemitones']
                  and abs(difference) > .5 and (difference > 0) == (raw_pitch > row['midi'])):
                add(row, 'unstable-target', .45, 'between-semitones', gameMidi=raw_pitch, semitones=difference)
            if (span['spread'] >= THRESHOLDS['contourSpreadSemitones']
                    and length >= THRESHOLDS['contourSpreadMinimumSeconds']):
                add(row, 'unstable-target', .45, 'wide-contour', spread=span['spread'])
        elif span and length >= THRESHOLDS['unverifiedMinimumSeconds']:
            add(row, 'insufficient-evidence', .3 + .2 * _clip((length - .2) / .4), 'unvoiced-contour',
                voicedFraction=span['voicedFraction'])
        merged = {events[i].get('midi') for i in record_ids(row) if i in events}
        if len(record_ids(row)) > 1 and len(merged) > 1:
            add(row, 'unstable-target', .3, 'merged-events', sourceEvents=len(record_ids(row)),
                lowMidi=min(merged), highMidi=max(merged))

        # Lead identity: optional KARA2 branches of the same vocal stem.
        lead_level, backing_level = _rms(lead_env, hop, row['start'], row['end']), _rms(backing_env, hop, row['start'], row['end'])
        if lead_level is not None and backing_level is not None and backing_level >= THRESHOLDS['audibleRms']:
            margin = 20 * math.log10((backing_level + 1e-7) / (lead_level + 1e-7))
            row['backingDb'] = margin
            if margin >= THRESHOLDS['backingDominanceDb']:
                add(row, 'voice-identity', .5 + .3 * _clip((margin - 10) / 10), 'backing-dominant', backingDb=margin)
        other = _pitch_span(backing_contour, row['start'], row['end'])
        if (difference is not None and abs(difference) > THRESHOLDS['targetDisagreementSemitones'] and other
                and other['usable'] and abs(other['median'] - row['midi']) <= THRESHOLDS['backingContourAgreementSemitones']):
            add(row, 'voice-identity', long_note, 'matches-backing-contour', semitones=difference)

        if row['hasSource']:
            correction = row['record'].get('vocalPhaseCorrectionSeconds')
            shift = row['scoreStart'] - (row['start'] - (correction if _finite(correction) else 0.))
            row['onsetShift'] = shift
            if abs(shift) >= max(THRESHOLDS['onsetShiftSeconds'], THRESHOLDS['onsetShiftBeats'] * spb):
                add(row, 'timing', .4 + .3 * _clip((abs(shift) / spb - .15) / .15), 'onset-shift', seconds=shift)
            written, sung = row['endBeat'] - row['startBeat'], length / spb
            if (abs(written - sung) >= THRESHOLDS['durationDifferenceBeats']
                    and max(written, sung) / max(min(written, sung), 1e-6) >= THRESHOLDS['durationRatio']):
                add(row, 'timing', .45, 'duration', writtenBeats=written, sungBeats=sung)
            if row['record'].get('fallback') is True:
                add(row, 'timing', .5, 'rhythm-fallback')
            if seam_ids & set(record_ids(row)):
                add(row, 'timing', .3, 'chunk-seam')
            if beats is not None:
                nearest = float(beats[np.argmin(np.abs(beats - row['start']))])
                if abs(nearest - row['start']) <= spb:
                    position = (nearest - offset) / spb
                    drift = (position - round(position)) * spb
                    if abs(drift) >= max(THRESHOLDS['onsetShiftSeconds'], THRESHOLDS['onsetShiftBeats'] * spb):
                        add(row, 'timing', .4, 'grid-drift', seconds=drift)

        # Re-articulation needs both a syllable boundary and an energy dip:
        # either one alone splits far too many sustained notes.
        if boundary is not None and vocal_env is not None and typical_onset is not None and row['hasSource']:
            if length >= THRESHOLDS['reattackMinimumSeconds']:
                inner = _window(edge_time, edge, row['start'] + .15, row['end'] - .12)
                if len(inner):
                    at = float(_window(edge_time, edge_time, row['start'] + .15, row['end'] - .12)[int(np.argmax(inner))])
                    dip = _dip(vocal_env, hop, at)
                    if float(inner.max()) >= typical_onset and dip is not None and dip <= THRESHOLDS['reattackDipRatio']:
                        add(row, 'reattack', .6, 'inner-boundary', seconds=at, edge=float(inner.max()), dip=dip)
            following = rows[index + 1] if index + 1 < len(rows) else None
            if (following and following['hasSource'] and following['midi'] == row['midi']
                    and 0 <= following['start'] - row['end'] <= .03 and following.get('onsetEdge') is not None
                    # Weak relative to this song's own typical onset, so a song
                    # whose onsets all look alike flags nothing.
                    and following['onsetEdge'] <= THRESHOLDS['weakBoundaryRatio'] * typical_onset):
                dip = _dip(vocal_env, hop, following['start'])
                if dip is not None and dip >= THRESHOLDS['flatEnergyRatio']:
                    add(following, 'reattack', .35, 'split-without-attack', seconds=following['start'],
                        edge=following['onsetEdge'], dip=dip)
    available = {'gameTiming': bool(timing), 'gameEvents': bool(events), 'vocalContour': contour is not None,
                 'backingContour': backing_contour is not None, 'leadBranch': lead_env is not None,
                 'backingBranch': backing_env is not None, 'vocalEnvelope': vocal_env is not None,
                 'syllableBoundary': boundary is not None, 'chords': bool(project.get('chords')),
                 'trackedBeats': beats is not None}
    return rows, available


def record_ids(row: dict) -> list:
    ids = row['record'].get('sourceIds')
    return [i for i in ids if isinstance(i, str)] if isinstance(ids, list) else []


def _note_priority(row: dict) -> float:
    weights = sorted((f['weight'] for f in row['findings']), reverse=True)
    return weights[0] + .25 * sum(weights[1:]) if weights else 0.


def _candidates(rows: list[dict]) -> list[list[dict]]:
    """Adjacent flagged notes inside one breath, with a little sung context."""
    limits = THRESHOLDS
    breaths, used = [[]], set()
    for previous, row in zip([None] + rows, rows):
        if previous is not None:
            apart = (row['start'] - previous['end'] >= limits['breathGapSeconds'] if row['hasSource'] and previous['hasSource']
                     else row['startBeat'] - previous['endBeat'] >= limits['breathGapBeats'])
            if apart:
                breaths.append([])
        breaths[-1].append(row)
    result = []
    for breath in breaths:
        flagged = [i for i, row in enumerate(breath) if row['findings']]
        clusters = []
        for i in flagged:
            start = clusters[-1][0] if clusters else None
            if (clusters and i - clusters[-1][-1] <= limits['clusterBridgeNotes'] + 1
                    and breath[i]['endBeat'] - breath[start]['startBeat'] <= limits['maximumPhraseBeats']):
                clusters[-1].append(i)
            else:
                clusters.append([i])
        for cluster in clusters:
            left, right = cluster[0], cluster[-1]
            span = lambda a, b: breath[b]['endBeat'] - breath[a]['startBeat']
            free = lambda i: 0 <= i < len(breath) and id(breath[i]) not in used and not breath[i]['findings']
            # One neighbour each side, then more until the excerpt is long enough to hear.
            for step in range(8):
                grew = False
                for side in ('left', 'right'):
                    if step and span(left, right) >= limits['minimumPhraseBeats']:
                        break
                    index = left - 1 if side == 'left' else right + 1
                    if free(index) and span(min(left, index), max(right, index)) <= limits['maximumPhraseBeats']:
                        left, right, grew = min(left, index), max(right, index), True
                if not grew:
                    break
            members = breath[left:right + 1]
            used.update(id(row) for row in members)
            result.append(members)
    return result


def _evidence_lines(members: list[dict], reasons: list[str]) -> list[str]:
    lines = []
    found = [(row, f) for row in members for f in row['findings']]

    def of(code, kind=None):
        return [(row, f) for row, f in found if f['code'] == code and (kind is None or f['kind'] == kind)]

    def median(items, key):
        return float(np.median([f[key] for _, f in items]))

    for code in reasons:
        if code == 'octave':
            items = of(code)
            above = sum(f['semitones'] > 0 for _, f in items)
            lines.append(f"{len(items)} 个音的 FCPE 音高轮廓与 GAME 记谱相差约八度（轮廓偏高 {above} 个、偏低 {len(items) - above} 个）；FCPE 偶有八度折半，两个模型不一致，未改谱。")
        elif code == 'voice-identity':
            items = of(code, 'backing-dominant')
            if items:
                lines.append(f"{len(items)} 个音处 KARA2 伴唱分支比主唱分支响约 {median(items, 'backingDb'):.0f} dB；可能是叠声或合唱，主唱归属未核实。")
            items = of(code, 'matches-backing-contour')
            if items:
                lines.append(f"{len(items)} 个音与人声整体轮廓不符，却与伴唱分支的音高轮廓一致。")
        elif code == 'unstable-target':
            items = of(code, 'contour-disagreement')
            if items:
                line = f"{len(items)} 个音的 FCPE 轮廓中位与记谱相差 {median(items, 'semitones'):+.1f} 半音（非八度关系）。"
                chord = next((f for _, f in items if f.get('chordSupports') == 'contour'), None)
                if chord:
                    line += f"轮廓音是和弦 {chord['chord']} 的和弦音，记谱音不是。"
                lines.append(line)
            items = of(code, 'between-semitones')
            if items:
                lines.append(f"{len(items)} 个音的 GAME 原始音高落在两个半音之间（如 {items[0][1]['gameMidi']:.2f}），轮廓偏向相邻半音。")
            items = of(code, 'wide-contour')
            if items:
                lines.append(f"{len(items)} 个音内部的音高轮廓跨度约 {median(items, 'spread'):.1f} 半音，可能含滑音或未分开的转音。")
            items = of(code, 'merged-events')
            if items:
                lines.append(f"{len(items)} 个音由多个不同音高的 GAME 原始事件合并而成。")
        elif code == 'reattack':
            items = of(code, 'inner-boundary')
            if items:
                lines.append(f"长音内部（原音频 {items[0][1]['seconds']:.2f} 秒）同时有音节边界与能量凹陷，可能漏记一次重新起音。")
            items = of(code, 'split-without-attack')
            if items:
                lines.append(f"{len(items)} 处同音分开的位置没有音节边界和能量凹陷，可能是同一个长音。")
        elif code == 'timing':
            items = of(code, 'onset-shift')
            if items:
                worst = max(items, key=lambda item: abs(item[1]['seconds']))[1]['seconds']
                lines.append(f"{len(items)} 个音的谱面起点与演唱起点相差最多 {abs(worst) * 1000:.0f} 毫秒（谱面{'偏晚' if worst > 0 else '偏早'}）。")
            items = of(code, 'duration')
            if items:
                f = items[0][1]
                lines.append(f"{len(items)} 个音的记谱时值与演唱时值相差一倍以上（如记 {f['writtenBeats']:.2f} 拍，唱 {f['sungBeats']:.2f} 拍）。")
            items = of(code, 'grid-drift')
            if items:
                drift = float(np.median([abs(f['seconds']) for _, f in items]))
                lines.append(f"这里跟踪到的拍点与等速谱面网格相差约 {drift * 1000:.0f} 毫秒，拍位在这一段不确定。")
            if of(code, 'rhythm-fallback'):
                lines.append('这里的节奏推断使用了回退拼写。')
            if of(code, 'chunk-seam'):
                lines.append('这里跨过 GAME 推理分块的接缝，起止时间经过重叠裁剪。')
        elif code == 'insufficient-evidence':
            items = of(code)
            lowest = min(f['voicedFraction'] for _, f in items)
            lines.append(f"{len(items)} 个音在 FCPE 轮廓里有声帧不足（最低 {lowest * 100:.0f}%），无法独立核对音高。")
    return lines[:6]


def review_phrases(project: dict, evidence: dict | None = None) -> tuple[dict | None, dict]:
    """Pure detector. Returns (canonical review or None, diagnostics); never edits ``project``.

    ``evidence`` keys, all optional: ``timing`` and ``chunkSeams`` (GAME score
    evidence), ``events`` (GAME raw events with ids), ``contour`` and
    ``backingContour`` (``time``/``f0``/``activation`` arrays), ``envelopes``
    (``hop`` plus ``vocals``/``lead``/``backing`` RMS arrays) and ``boundary``
    (``time``/``edge`` arrays).
    """
    part = next((p for p in project.get('parts') or [] if isinstance(p, dict) and p.get('id') == PART_ID), None)
    if part is None:
        return None, {'version': VERSION, 'status': 'skipped', 'reason': 'no GAME lead part'}
    rows, available = _measure_notes(project, part, evidence or {})
    offset, spb = _time_map(project)
    duration = (project.get('originalAudio') or {}).get('duration')
    last = float(duration) if _finite(duration) and duration > 0 else math.inf
    candidates = []
    for members in _candidates(rows):
        by_reason: dict[str, float] = {}
        for row in members:
            for finding in row['findings']:
                by_reason[finding['code']] = by_reason.get(finding['code'], 0.) + finding['weight']
        reasons = sorted(by_reason, key=lambda code: (-by_reason[code], REASON_CODES.index(code)))
        # A single faint hint must not add a reason label to the phrase; the
        # strongest reason always stays so a listed phrase is never unlabelled.
        reasons = [code for index, code in enumerate(reasons)
                   if not index or by_reason[code] >= THRESHOLDS['minimumReasonWeight']]
        notes = sorted((_note_priority(row) for row in members if row['findings']), reverse=True)
        # Diminishing sum: a long run of one mild finding must not outrank a clear one.
        priority = sum(value * .6 ** index for index, value in enumerate(notes))
        if priority >= THRESHOLDS['minimumPhrasePriority']:
            candidates.append({'members': members, 'reasons': reasons, 'priority': priority})
    # Greedy order that prefers showing different kinds of risk first.
    ordered, seen = [], {}
    pool = sorted(candidates, key=lambda c: (-c['priority'], c['members'][0]['startBeat']))
    while pool and len(ordered) < MAX_PHRASES:
        best = max(pool, key=lambda c: (c['priority'] * .6 ** seen.get(c['reasons'][0], 0), -c['members'][0]['startBeat']))
        pool.remove(best)
        seen[best['reasons'][0]] = seen.get(best['reasons'][0], 0) + 1
        ordered.append(best)
    chronological = sorted(ordered, key=lambda c: c['members'][0]['startBeat'])
    phrases, details = [], []
    for candidate in ordered:
        members = candidate['members']
        start_beat, end_beat = members[0]['startBeat'], max(row['endBeat'] for row in members)
        start = _clip(offset + start_beat * spb, 0., last)
        end = _clip(offset + end_beat * spb, 0., last)
        if end <= start or start_beat < 0:
            continue  # outside the playable recording: nothing to listen to
        phrase_id = f"lead-phrase-{chronological.index(candidate) + 1}"
        phrases.append({'id': phrase_id, 'startBeat': round(start_beat, 4), 'endBeat': round(end_beat, 4),
                        'startSeconds': round(start, 3), 'endSeconds': round(end, 3),
                        'reasonCodes': candidate['reasons'], 'evidence': _evidence_lines(members, candidate['reasons'])})
        details.append({'id': phrase_id, 'orderingKey': round(candidate['priority'], 4),
                        'notes': [{'id': row['id'], 'midi': row['midi'], 'startBeat': round(row['startBeat'], 4),
                                   'sourceStartSeconds': round(row['start'], 4), 'sourceEndSeconds': round(row['end'], 4),
                                   'findings': row['findings']} for row in members]})
    counts = {code: sum(any(f['code'] == code for f in row['findings']) for row in rows) for code in REASON_CODES}
    review = {'version': VERSION, 'partId': PART_ID, 'phrases': phrases,
              'coverage': {'inspectedNotes': sum(row['inspected'] for row in rows), 'totalNotes': len(rows)}}
    diagnostics = {'version': VERSION, 'status': 'complete', 'partId': PART_ID, 'modifiesScore': False,
                   'referenceNotesUsed': False, 'claimsMusicalCorrectness': False,
                   'orderingKeyMeaning': 'review order only; not a probability, accuracy or confidence',
                   'inspectedMeaning': 'notes whose span has a usable voiced FCPE contour for an independent pitch comparison',
                   'availableEvidence': available, 'thresholds': THRESHOLDS, 'coverage': review['coverage'],
                   'flaggedNotesByReason': counts, 'flaggedNotes': sum(bool(row['findings']) for row in rows),
                   'candidatePhrases': len(candidates), 'phrases': details}
    return review, diagnostics


def _arrays(path: Path, fields: tuple[str, ...]) -> dict | None:
    try:
        if not path.is_file() or path.is_symlink() or path.stat().st_size > MAX_ARRAY_BYTES:
            return None
        with np.load(path, allow_pickle=False) as stored:
            return {field: stored[field] for field in fields}
    except Exception:  # noqa: BLE001 - unreadable optional evidence only removes its checks
        return None


def mixed_vocal_contour(directory: Path) -> dict | None:
    """Use the FCPE track for this job's mixed vocals, never the lead branch."""
    for folder in ('multi-source-models', 'quality-models', 'game'):
        contour = _arrays(directory / folder / 'vocals-fcpe.npz', ('time', 'f0', 'activation'))
        if contour:
            return contour
    return None


def _envelope(path: Path) -> tuple[np.ndarray, float] | None:
    """10 ms RMS of a stem, streamed so a long recording is never held in memory."""
    try:
        import soundfile as sf
        if not path.is_file() or path.is_symlink():
            return None
        with sf.SoundFile(path) as audio:
            size = max(1, round(audio.samplerate * .01))
            if audio.frames > audio.samplerate * 3600:
                return None
            pieces = []
            for block in audio.blocks(blocksize=size * 2000, dtype='float32', always_2d=True):
                mono = block.mean(axis=1)
                count = len(mono) // size
                if count:
                    pieces.append(np.sqrt(np.mean(mono[:count * size].reshape(count, size) ** 2, axis=1)))
            return (np.concatenate(pieces), size / audio.samplerate) if pieces else None
    except Exception:  # noqa: BLE001
        return None


def load_evidence(directory: Path) -> dict:
    """Read whatever this job saved. Read-only; every piece is optional."""
    directory = Path(directory)
    evidence: dict = {}
    for path, pick in ((directory / 'game/score-evidence.json', lambda d: d.get('details')),
                       (directory / 'quality-evidence.json', lambda d: (d.get('game') or {}).get('details'))):
        try:
            details = pick(read_json(path)) if path.is_file() else None
        except (OSError, ValueError, AttributeError):
            details = None
        if isinstance(details, dict) and isinstance(details.get('timing'), list):
            evidence.update(timing=details['timing'], chunkSeams=details.get('chunkSeams') or [])
            recovery = (details.get('foregroundPath') or {}).get('phraseRecovery')
            if isinstance(recovery, dict):
                evidence['phraseRecovery'] = recovery
            break
    try:
        raw = read_json(directory / 'game/raw.json')
        evidence['events'] = [dict(event, id=f'game-{index}') for index, event in enumerate(raw['events'])]
        if (directory / 'branch-scores/raw.json').is_file() and any(
                r.get('noteId', '').startswith('lead-') for r in evidence.get('timing', []) if isinstance(r, dict)):
            solo = read_json(directory / 'branch-scores/raw.json')
            evidence['events'].extend(dict(e, id=f'lead-{i}') for i, e in enumerate(solo['events']))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    fields = ('time', 'f0', 'activation')
    contour = mixed_vocal_contour(directory)
    if contour:
        evidence['contour'] = contour
    evidence['backingContour'] = _arrays(directory / 'backing/vocals-fcpe.npz', fields)
    evidence['boundary'] = _arrays(directory / 'game/syllable-boundary.npz', ('time', 'edge'))
    envelopes = {}
    for key, name in (('vocals', 'stem-vocals.wav'), ('lead', 'stem-lead.wav'), ('backing', 'stem-backing.wav')):
        loaded = _envelope(directory / name)
        if loaded and envelopes.get('hop', loaded[1]) == loaded[1]:
            envelopes[key], envelopes['hop'] = loaded
    evidence['envelopes'] = envelopes
    return evidence


def review_job(directory: Path, project: dict) -> tuple[dict | None, dict]:
    """Detector over one saved job. Reads only; writes nothing."""
    return review_phrases(project, load_evidence(Path(directory)))


def attach_lead_phrase_review(directory: Path, project: dict, status=None) -> dict:
    """Pipeline hook: add the optional review to a copy of ``project``.

    Only ``source.analysis`` gains keys; parts and chords are untouched. Any
    failure keeps the project exactly as received: a review must never block,
    fail or alter an upload. Cancellation is the one thing that propagates.
    """
    directory = Path(directory)
    if status is not None:
        # A cancelled job must stop here; any other status problem only logs.
        try:
            status.update(99, STAGE, '正在整理主旋律疑句（不改动音符）。')
        except Cancelled:
            raise
        except Exception:  # noqa: BLE001
            logging.exception('Lead phrase review stage was not recorded')
        status.check_cancelled()
    try:
        review, diagnostics = review_job(directory, project)
        if review is None:
            return project
        result = copy.deepcopy(project)
        analysis = result['source'].setdefault('analysis', {})
        analysis['leadPhraseReview'] = review
        quality = analysis.setdefault('quality', {})
        # These are separator outputs, not singer identities. Expose each only if it exists.
        if isinstance(result.get('id'), str) and JOB_ID.fullmatch(result['id']):
            for branch in ('lead', 'backing'):
                stem = directory / f'stem-{branch}.wav'
                if stem.is_file() and not stem.is_symlink():
                    quality.setdefault(f'{branch}AudioUrl', f"/api/audio/{result['id']}/{stem.name}")
        try:
            atomic_json(directory / EVIDENCE_FILE, diagnostics)
        except (OSError, ValueError):
            logging.exception('Lead phrase diagnostics were not saved; the review itself is kept')
        return _with_lead_ownership(directory, result)
    except Cancelled:
        raise
    except Exception:  # noqa: BLE001 - optional warning layer
        logging.exception('Lead phrase review failed; score kept without it')
        return project


def _with_lead_ownership(directory: Path, project: dict) -> dict:
    """Add the two singer-ownership layers after the review; neither changes a note.

    ``leadOwnership`` lists the phrases located in the KARA2 backing branch,
    which a Solo must not take as proven lead. ``leadIdentityDisputes`` is a
    warning for shared-voice phrases where the lead branch carries a different
    line. They fail independently: a failure keeps whatever was already built.
    """
    # Measure performance bends only after ownership checks. The sidecar is
    # opt-in listening evidence; no step rewrites source events or score notes.
    for module, hook in (('lead_ownership', 'attach_lead_ownership'),
                         ('lead_competition', 'attach_lead_identity_disputes'),
                         ('lead_onset_preview', 'attach_lead_onset_preview')):
        try:
            from importlib import import_module
            project = getattr(import_module(f'.{module}', __package__), hook)(directory, project)
        except Cancelled:
            raise
        except Exception:  # noqa: BLE001 - optional layers
            logging.exception('%s failed; review kept without it', hook)
    return project
