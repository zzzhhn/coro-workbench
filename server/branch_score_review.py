"""An opt-in pair of singing scores, not a decision about the foreground singer."""

import logging
import math
import re
import subprocess
import sys

import numpy as np
import soundfile as sf

from . import config, game
from .separator_conflict import primary_receipt_matches
from .separator_stems import file_sha256, job_stems, stem_hashes
from .singing_evidence import acoustic_evidence
from .singing_pipeline import build_singing_notes
from .storage import Cancelled, atomic_json, read_json

VERSION = 'vocal-branch-scores-1'
FIELD = 'branchScoreReview'


def _finite(x):
    return isinstance(x, (int, float, np.integer, np.floating)) and not isinstance(x, (bool, np.bool_)) and math.isfinite(x)


def _check_raw(raw, path, sha, seconds, weights):
    if not (raw['sourceAudio'] == str(path) and raw['sourceSha256'] == sha
            and raw['model'] == 'medium' and raw['steps'] == 8 and raw['referenceUsed'] is False
            and raw['thresholds'] == [.2, .2] and raw['language'] == 'zh'
            and raw['startSeconds'] == 0 and abs(raw['seconds'] - seconds) <= .001
            and raw['modelHashes'] == weights):
        raise ValueError('GAME recognition is not bound to the expected stream, model and clock')


def transcribe_branch_file(stem, folder, status, grid, key, expected, event_prefix):
    """Recognize one actual stream; the caller, not this decoder, names the branch."""
    root = game.model_root()
    game.run_helper([sys.executable, '-m', 'server.game_runner', '--model', str(root/'medium'),
                     '--source', str(root/'source'), '--audio', str(stem), '--output', str(folder/'raw.json'),
                     '--steps', '8', '--max-chunk-seconds', '30'], folder/'game.log', status)
    raw = read_json(folder/'raw.json')
    if raw.get('sourceSha256') != expected:
        raise ValueError('The branch changed before GAME read it')
    atomic_json(folder/'inputs.json', {'vocals': str(stem)})
    quality = config.MODELS_DIR / 'audio-quality'
    game.run_helper([str(quality/'.venv/bin/python'), str(config.ROOT/'server/quality_runner.py'),
                     '--input', str(folder/'inputs.json'), '--models', str(quality), '--output', str(folder),
                     '--skip-voice-verification'], folder/'contour.log', status)
    pcm = subprocess.check_output([config.binary('ffmpeg'), '-v', 'error', '-nostdin', '-i', str(stem),
                                   '-f', 'f32le', '-ac', '1', '-ar', '22050', '-'])
    events = [dict(e, id=f'{event_prefix}-{i}') for i, e in enumerate(raw['events'])]
    notes, details = build_singing_notes(events, [], grid, key,
        acoustic_evidence(np.frombuffer(pcm, dtype='<f4'), 22050, folder/'vocals-fcpe.npz'), segments=raw.get('segments'))
    atomic_json(folder/'notation.json', {'notes': notes, 'details': details,
                                        'contourSha256': file_sha256(folder/'vocals-fcpe.npz')})
    return notes, details, raw


def _line(notes, timing, prefix, total_beats, seconds):
    if len(notes) != len(timing) or len(notes) > 16_384:
        raise ValueError('Incomplete branch note timing')
    by_id = {prefix + t['noteId']: t for t in timing}
    if len(by_id) != len(notes) or {n['id'] for n in notes} != by_id.keys():
        raise ValueError('Ambiguous branch note identity')
    line = []
    previous_end = 0.
    for note in notes:
        t = by_id[note['id']]
        a, d, p = note['start'], note['duration'], note['midi']
        source, end = t['sourceStartSeconds'], t['sourceEndSeconds']
        if (not all(_finite(x) for x in (a, d, source, end)) or a < previous_end - 1e-6 or d <= 0
                or a + d > total_beats + 1e-6 or type(p) is not int or not 0 <= p <= 127
                or note.get('origin') != 'transcribed' or t.get('fallback') is not False
                or source < 0 or not source < end <= seconds + .011):
            raise ValueError('No valid shared clock for branch notation')
        lo, hi = round(source * 1000), min(round(end * 1000), round(seconds * 1000))
        if hi <= lo:
            raise ValueError('Cannot locate the event in the original recording')
        line.append({'id': note['id'], 'midi': p, 'start': float(a), 'duration': float(d),
                     'sourceStartMs': lo, 'sourceEndMs': hi})
        if note.get('vocalDelivery') == 'spoken':
            line[-1]['vocalDelivery'] = 'spoken'
        previous_end = a + d
    return line


def attach(directory, project, request, status):
    if request.get('branch_scores') is not True or project.get('source', {}).get('kind') != 'audio':
        return project
    return recognize(directory, project, request, status)


def recognize(directory, project, request, status):
    """Decode and validate once. This function never selects or edits a Solo."""
    status.check_cancelled()
    source = project['source']
    analysis = source.get('analysis') or {}
    field = {'version': VERSION, 'status': 'failed'}
    try:
        directory = directory.resolve()
        grid, audio, meter = analysis['rhythm'], project['originalAudio'], project['timeSignature']
        bpm, offset, upload = grid['bpm'], grid['offsetSeconds'], request.get('uploadSha256')
        if (not re.fullmatch(r'[a-f0-9]{64}', upload or '') or not _finite(bpm) or bpm <= 0 or not _finite(offset)
                or abs(project['tempo'] - bpm) > 1e-5 or abs(audio['tempo'] - bpm) > 1e-5
                or abs(audio['offsetSeconds'] - offset) > 1e-5):
            raise ValueError('Original recording and notation clocks differ')
        paths = job_stems(directory)
        hashes = stem_hashes(paths)
        info = {k: sf.info(p) for k, p in paths.items()}
        frames = info['vocals'].frames
        seconds = frames / 44100
        if (frames <= 0 or any((q.samplerate, q.channels, q.frames) != (44100, 2, frames) for q in info.values())
                or not primary_receipt_matches(directory, paths['vocals'], hashes, frames)):
            raise ValueError('The two labelled outputs do not belong to this vocal input')
        total = project['measures'] * meter[0] * 4 / meter[1]
        formal = analysis['game']['inference']
        weights = formal['modelHashes']
        if (set(weights) != {k+'.onnx' for k in ('encoder','segmenter','estimator','dur2bd','bd2dur')}
                or not all(re.fullmatch(r'[a-f0-9]{64}', w) for w in weights.values())):
            raise ValueError('Missing formal model fingerprints')
        _check_raw(formal, paths['vocals'], hashes['vocals'], seconds, weights)
        back_raw = read_json(directory/'backing/raw.json')
        _check_raw(back_raw, paths['backing'], hashes['backing'], seconds, weights)
        audit = analysis['backingHarmony']
        back_details = read_json(directory/'backing/score-evidence.json')['details']
        parts = [p for p in project['parts'] if p['id']=='harmony-backing' and p['role']=='harmony']
        back_notes = parts[0]['notes'] if len(parts) == 1 else []
        if (audit.get('status') != 'complete' or audit.get('version') != 'backing-dominant-line-1'
                or len(back_raw['events']) != audit.get('rawEvents') or len(back_notes) != audit.get('scoreNotes')
                or len(parts) > 1):
            raise ValueError('No complete formal backing transcription')
        back = _line(back_notes, back_details['timing'], 'backing-', total, seconds)
        folder = directory/'branch-scores'
        folder.mkdir(exist_ok=False)
        status.update(99, 'vocal-branch-scores', '正在用同一模型核对分离主唱、总人声与伴唱的音高和起音。')
        notes, details, raw = transcribe_branch_file(paths['lead'], folder, status, grid, project['key'], hashes['lead'], 'lead')
        _check_raw(raw, paths['lead'], hashes['lead'], seconds, weights)
        if details['version'] != back_details['version'] or stem_hashes(paths) != hashes:
            raise ValueError('The two lines do not share the same notation or source evidence')
        lead = _line(notes, details['timing'], '', total, seconds)
        field = {'version': VERSION, 'status': 'ready', 'uploadSha256': upload, 'bpm': bpm, 'offsetSeconds': offset,
                 'timeSignature': meter, 'key': project['key'], 'durationSeconds': seconds, 'lead': lead, 'backing': back,
                 'stemSha256': hashes}
        status.check_cancelled()
        atomic_json(folder/'result.json', {**field, 'modelHashes': weights, 'steps': 8,
                    'notationVersion': details['version'], 'claimsSingerIdentity': False, 'lyricsUsed': False})
    except Cancelled:
        raise
    except Exception:
        logging.exception('Optional branch notation failed; original transcription retained')
        field = {'version': VERSION, 'status': 'failed'}
    status.check_cancelled()
    return {**project, 'source': {**source, 'analysis': {**analysis, FIELD: field}}}
