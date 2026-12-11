#!/usr/bin/env python3
"""Isolated recognition-only candidate from a saved separated-lead stem.

The intervention is exactly two upstream inputs: GAME and the dependent FCPE
contour run on a saved ``stem-lead.wav`` instead of the mixed ``stem-vocals.wav``
of the same job. Everything else is held at the formal setting: GAME Medium
ONNX, language zh, 8 steps, thresholds 0.2, 30 s maximum chunk, full song, no
lyrics, the original rhythm grid (tempo/offset), key and the shared
``build_singing_notes`` notation. Reference scores are never read.

A private protocol freeze file is the gate and the source of truth for which
songs and jobs may run. Its sha256 is verified before any inference against
``--expected-freeze-sha``. Outputs default
to ``<freeze-dir>/<song>/B/``; an existing receipt is never overwritten.
Inference runs under the machine-wide ``server.analysis_lock``.

Examples (from the candidate checkout):
    .venv/bin/python scripts/lead-input-candidate.py replay-a \
        --freeze /path/FREEZE.json --expected-freeze-sha <sha> --jobs /path/data --song song-one
    .venv/bin/python scripts/lead-input-candidate.py run-b \
        --freeze /path/FREEZE.json --expected-freeze-sha <sha> --jobs /path/data --song song-one --song song-two
    .venv/bin/python scripts/lead-input-candidate.py verify-b \
        --freeze /path/FREEZE.json --expected-freeze-sha <sha> --jobs /path/data --song song-one
"""
from __future__ import annotations

import argparse
import bisect
import copy
import datetime as dt
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

PROTOCOL = 'solo-input-ab-1'
CANDIDATE_VERSION = 'lead-input-candidate-b-1'
GAME_ARGS = ['--language', 'zh', '--steps', '8', '--max-chunk-seconds', '30']
JOB_ID = re.compile(r'[0-9a-f]{32}')
SONG_KEY = re.compile(r'[a-z0-9][a-z0-9._-]{0,63}')
HEX64 = re.compile(r'[0-9a-f]{64}')


def sha256(path: Path) -> str:
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _plain(value):
    # NumPy scalars from notation details are not JSON serialisable.
    if hasattr(value, 'item'):
        return value.item()
    raise TypeError(type(value).__name__)


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=_plain) + '\n')
    temporary.replace(path)


def read_json(path: Path):
    return json.loads(path.read_text())


def load_freeze(path: Path, expected: str) -> dict:
    if not path.is_file():
        raise SystemExit(f'BLOCKED: freeze file {path} missing; inference refused')
    if not expected:
        raise SystemExit('BLOCKED: --expected-freeze-sha required')
    digest = sha256(path)
    if digest != expected.lower():
        raise SystemExit(f'BLOCKED: freeze sha256 {digest} != expected {expected}')
    freeze = read_json(path)
    if freeze.get('protocol') != PROTOCOL:
        raise SystemExit(f"BLOCKED: freeze protocol {freeze.get('protocol')!r} != {PROTOCOL!r}")
    songs = freeze.get('songs')
    if not isinstance(songs, dict) or not songs:
        raise SystemExit('BLOCKED: freeze has no songs')
    for name, spec in songs.items():
        if not SONG_KEY.fullmatch(name):
            raise SystemExit(f'BLOCKED: unsafe song key {name!r}')
        if not isinstance(spec, dict) or not JOB_ID.fullmatch(str(spec.get('jobId', ''))):
            raise SystemExit(f'BLOCKED: song {name} needs a 32-hex jobId')
        hashes = spec.get('baselineSha256')
        if not isinstance(hashes, dict) or not hashes or not all(HEX64.fullmatch(str(v)) for v in hashes.values()):
            raise SystemExit(f'BLOCKED: song {name} needs hex baselineSha256 entries')
    return {'path': path.resolve(), 'sha256': digest, 'data': freeze}


def resolve_outputs(freeze: dict, output: Path | None) -> Path:
    base = (output or freeze['path'].parent).resolve()
    base.mkdir(parents=True, exist_ok=True)
    return base


def song_job(freeze: dict, jobs: Path, song: str) -> tuple[dict, Path]:
    spec = freeze['data']['songs'][song]
    job = (jobs / spec['jobId']).resolve()
    if job.parent != jobs.resolve() or not job.is_dir():
        raise SystemExit(f'BLOCKED: job directory {job} missing or outside --jobs')
    for name, digest in spec['baselineSha256'].items():
        target = (job / name).resolve()
        if not target.is_relative_to(job) or not target.is_file():
            raise SystemExit(f'BLOCKED: {song}: frozen input {name} missing')
        actual = sha256(target)
        if actual != digest:
            raise SystemExit(f'BLOCKED: {song}: {name} sha256 {actual} != frozen {digest}')
    return spec, job


def note_key(note: dict) -> tuple:
    return (note['id'], int(note['midi']), round(float(note['start']), 9), round(float(note['duration']), 9))


def compare_notes(expected: list[dict], actual: list[dict]) -> dict:
    left, right = [note_key(n) for n in expected], [note_key(n) for n in actual]
    mismatches = [{'index': i, 'expected': a, 'actual': b} for i, (a, b) in enumerate(zip(left, right)) if a != b]
    return {'expected': len(left), 'actual': len(right), 'identical': left == right, 'firstMismatches': mismatches[:10]}


def lead_part(project: dict) -> dict:
    leads = [p for p in project['parts'] if p['role'] == 'lead']
    if len(leads) != 1:
        raise ValueError(f'expected exactly one lead part, found {len(leads)}')
    return leads[0]


def candidate_project(project: dict, notes: list[dict], audit: dict, job_id: str) -> dict:
    """Copy the formal project; only the lead part's notes/label/stem change."""
    result = copy.deepcopy(project)
    for index, part in enumerate(result['parts']):
        if part['role'] == 'lead':
            result['parts'][index] = {**part, 'notes': notes,
                                      'name': f"{part.get('name', '主唱')}（候选 B：分离主唱输入）",
                                      'instrument': f"{part.get('instrument', 'GAME Medium')} on separated lead",
                                      'stemUrl': f'/api/audio/{job_id}/stem-lead.wav',
                                      'candidate': {'protocol': PROTOCOL, 'arm': 'B', 'formal': False}}
    analysis = result['source'].setdefault('analysis', {})
    analysis['gameFormalA'] = analysis.get('game')
    analysis['game'] = audit
    analysis.pop('rawProjectUrl', None)
    result['source'].setdefault('warnings', []).append(
        f'私有候选 B（{PROTOCOL}）：主唱 GAME 与 FCPE 输入改为已保存的分离主唱 stem；其余声部与原项目相同来源，未正式发布。')
    result['measures'] = max(result['measures'], math.ceil(max((n['start'] + n['duration'] for n in notes), default=0) / 4))
    return result


def notation(stem: Path, contour: Path, raw: dict, project: dict) -> tuple[list[dict], dict, list[dict]]:
    """Exactly the formal notation path (server.game.transcribe_lead), no lyrics."""
    import numpy as np
    from server import config, singing_pipeline
    from server.singing_evidence import acoustic_evidence
    if not Path(singing_pipeline.__file__).resolve().is_relative_to(ROOT):
        raise RuntimeError(f'server.singing_pipeline imported from outside checkout: {singing_pipeline.__file__}')
    events = [dict(e, id=f'game-{i}') for i, e in enumerate(raw['events'])]
    grid = project['source']['analysis']['rhythm']
    origin, spb = grid['offsetSeconds'], 60 / grid['bpm']
    if events and events[0]['start'] < origin - 1e-6:
        raise ValueError('first lead event precedes score origin')
    native = [dict(id=e['id'], midi=e['midi'], start=(e['start'] - origin) / spb, duration=(e['end'] - e['start']) / spb,
                   velocity=.7, origin='transcribed') for e in events]
    pcm = subprocess.check_output([config.binary('ffmpeg'), '-v', 'error', '-nostdin', '-i', str(stem),
                                   '-f', 'f32le', '-ac', '1', '-ar', '22050', '-'])
    signals = acoustic_evidence(np.frombuffer(pcm, dtype='<f4'), 22050, contour)
    return (*singing_pipeline.build_singing_notes(events, [], grid, project['key'], signals, None,
                                                   segments=raw.get('segments'))[:2], native)


def window_report(notes: list[dict], windows: list[dict]) -> list[dict]:
    """Pitch histogram per frozen window (notes scored by their midpoint)."""
    rows = []
    for window in windows:
        if 'startBeat' not in window or 'endBeat' not in window:
            continue
        lo, hi = float(window['startBeat']) / 4, float(window['endBeat']) / 4
        inside = [n for n in notes if lo <= n['start'] + n['duration'] / 2 < hi]
        counts: dict[int, int] = {}
        for note in inside:
            counts[int(note['midi'])] = counts.get(int(note['midi']), 0) + 1
        rows.append({'id': window.get('id'), 'kind': window.get('kind'), 'notes': len(inside),
                     'pitchHistogram': dict(sorted(counts.items()))})
    return rows


def onset_report(a_notes: list[dict], b_notes: list[dict], tolerance: float = .1) -> dict:
    """How A's onsets map onto B within a fixed onset tolerance."""
    starts = sorted((n['start'], int(n['midi'])) for n in b_notes)
    keys = [start for start, _ in starts]
    unmatched = octave = semitone = matched = 0
    for note in a_notes:
        index = bisect.bisect_left(keys, note['start'])
        candidates = [starts[i] for i in (index - 1, index) if 0 <= i < len(starts)]
        if not candidates:
            unmatched += 1
            continue
        start, midi = min(candidates, key=lambda row: abs(row[0] - note['start']))
        if abs(start - note['start']) > tolerance:
            unmatched += 1
        elif midi == note['midi']:
            matched += 1
        elif (midi - note['midi']) % 12 == 0:
            octave += 1
        else:
            semitone += 1
    return {'toleranceSeconds': tolerance, 'aOnsets': len(a_notes), 'matchedSamePitch': matched,
            'unmatched': unmatched, 'octaveChanged': octave, 'otherPitchChanged': semitone}


def contour_report(a_contour: Path, b_contour: Path) -> dict:
    import numpy as np
    with np.load(a_contour, allow_pickle=False) as a, np.load(b_contour, allow_pickle=False) as b:
        same_times = a['time'].shape == b['time'].shape and bool(np.allclose(a['time'], b['time']))
        comparable = same_times and a['f0'].shape == b['f0'].shape
        cents = (1200 * np.log2(np.maximum(b['f0'], 1e-9) / np.maximum(a['f0'], 1e-9))) if comparable else None
        return {'aSha256': sha256(a_contour), 'bSha256': sha256(b_contour), 'aFrames': int(a['time'].size),
                'bFrames': int(b['time'].size), 'sameFrameTimes': same_times,
                'contoursIdentical': not (comparable and not bool(np.array_equal(a['f0'], b['f0']))),
                'medianAbsCentDifference': float(np.median(np.abs(cents))) if comparable else None,
                'hopSeconds': float(a['time'][1] - a['time'][0]) if a['time'].size > 1 else None}


def compare_projects(formal: dict, candidate: dict) -> dict:
    a_lead, b_lead = lead_part(formal), lead_part(candidate)
    others = lambda p: [q for q in p['parts'] if q['role'] != 'lead']
    grid = lambda p: p['source'].get('analysis', {}).get('rhythm')
    return {'partIds': [p['id'] for p in formal['parts']] == [p['id'] for p in candidate['parts']],
            'nonLeadPartsIdentical': others(formal) == others(candidate),
            'tempo': formal['tempo'] == candidate['tempo'], 'key': formal['key'] == candidate['key'],
            'timeSignature': formal['timeSignature'] == candidate['timeSignature'],
            'rhythmGrid': grid(formal) == grid(candidate), 'chords': formal['chords'] == candidate['chords'],
            'leadNotes': compare_notes(a_lead['notes'], b_lead['notes'])}


def replay_a(freeze: dict, jobs: Path, song: str, output: Path | None = None) -> dict:
    """Rebuild the formal lead from its saved events + contour; must match project.json."""
    spec, job = song_job(freeze, jobs, song)
    dest = resolve_outputs(freeze, output) / song / 'A-replay.json'
    if dest.exists(): raise SystemExit('Refusing to overwrite A replay receipt')
    project = read_json(job / 'project.json')
    raw = read_json(job / 'game/raw.json')
    notes, details, native = notation(job / 'stem-vocals.wav', job / 'multi-source-models/vocals-fcpe.npz', raw, project)
    raw_project = read_json(job / 'game-raw-project.json')
    result = {'song': song, 'jobId': spec['jobId'], 'createdUtc': now(), 'protocol': PROTOCOL, 'checkout': str(ROOT),
              'freeze': {'path': str(freeze['path']), 'sha256': freeze['sha256']},
              'inputs': {p: sha256(job / p) for p in ('project.json', 'game/raw.json', 'stem-vocals.wav',
                                                     'multi-source-models/vocals-fcpe.npz', 'game-raw-project.json')},
              'notationVersion': details['version'],
              'scoreNotes': compare_notes(lead_part(project)['notes'], notes),
              'rawNotes': compare_notes(lead_part(raw_project)['notes'], native)}
    result['identical'] = result['scoreNotes']['identical'] and result['rawNotes']['identical']
    write_json(dest, result)
    return result


def run_logged(command: list[str], log: Path) -> dict:
    started = time.monotonic()
    with log.open('w') as handle:
        code = subprocess.run(command, cwd=ROOT, stdout=handle, stderr=subprocess.STDOUT).returncode
    record = {'command': command, 'returncode': code, 'seconds': round(time.monotonic() - started, 3), 'log': log.name}
    if code:
        raise RuntimeError(f'command failed ({code}); see {log}')
    return record


def git(*args: str) -> str:
    return subprocess.run(['git', *args], cwd=ROOT, capture_output=True, text=True).stdout.strip()


def run_b(freeze: dict, jobs: Path, song: str, output: Path | None) -> dict:
    from server import analysis_lock, config
    from server.game import VERSION as GAME_VERSION, model_root, runtime_health
    spec, job = song_job(freeze, jobs, song)
    out = resolve_outputs(freeze, output) / song / 'B'
    stem = job / 'stem-lead.wav'
    if not stem.is_file():
        raise SystemExit(f'BLOCKED: {song}: stem-lead.wav missing')
    if (out / 'receipt.json').exists():
        raise SystemExit(f'{out}/receipt.json exists; refusing to overwrite a completed candidate run')
    (out / 'game').mkdir(parents=True, exist_ok=True)
    (out / 'fcpe').mkdir(parents=True, exist_ok=True)
    source_before = {name: sha256(job / name) for name in spec['baselineSha256']} | {'stem-lead.wav': sha256(stem)}
    receipt = {'protocol': PROTOCOL, 'candidateVersion': CANDIDATE_VERSION, 'arm': 'B', 'song': song, 'jobId': spec['jobId'],
               'formal': False, 'freeze': {'path': str(freeze['path']), 'sha256': freeze['sha256']},
               'startedUtc': now(), 'checkout': str(ROOT), 'gitHead': git('rev-parse', 'HEAD'),
               'gitDirtyServer': git('status', '--porcelain', '--', 'server'),
               'python': sys.executable,
               'intervention': 'GAME + FCPE input = saved separated stem-lead.wav (formal: stem-vocals.wav)',
               'held': {'model': 'GAME 1.0.3 Medium ONNX', 'gameVersion': GAME_VERSION, 'language': 'zh', 'steps': 8,
                        'thresholds': [.2, .2], 'maxChunkSeconds': 30, 'fullSong': True, 'lyrics': None,
                        'grid': 'original project.json source.analysis.rhythm', 'key': 'original project.json key',
                        'notation': 'server.singing_pipeline.build_singing_notes (no words, no nucleus)'},
               'omitted': ['SOFA syllable-boundary evidence (evidence-only in formal path, never read by notation)',
                           'CREPE voice verification (the formal backing path also skips it; contour unaffected)'],
               'referenceNotesUsed': False, 'steps': {}, 'errors': []}
    receipt['sourceBefore'] = source_before
    write_json(out / 'receipt.json.partial', receipt)
    status = 'failed'
    try:
        if not runtime_health()['ready']:
            raise RuntimeError('GAME Medium runtime not ready')
        root = model_root()
        waiter = lambda first: first and print(f'[lock] waiting for {analysis_lock.holder()}', flush=True)
        with analysis_lock.hold(waiter):
            receipt['lock'] = {'path': str(analysis_lock.lock_path()), 'acquiredUtc': now()}
            print(f'[{song}] GAME on separated lead', flush=True)
            receipt['steps']['game'] = run_logged(
                [sys.executable, '-m', 'server.game_runner', '--model', str(root / 'medium'), '--source', str(root / 'source'),
                 '--audio', str(stem), '--output', str(out / 'game/raw.json'), *GAME_ARGS], out / 'game/inference.log')
            write_json(out / 'fcpe/inputs.json', {'vocals': str(stem.resolve())})
            print(f'[{song}] FCPE on separated lead', flush=True)
            receipt['steps']['fcpe'] = run_logged(
                [str(config.MODELS_DIR / 'audio-quality/.venv/bin/python'), str(ROOT / 'server/quality_runner.py'),
                 '--input', str(out / 'fcpe/inputs.json'), '--models', str(config.MODELS_DIR / 'audio-quality'),
                 '--output', str(out / 'fcpe'), '--skip-voice-verification'], out / 'fcpe/contour.log')
            receipt['lock']['releasedUtc'] = now()
        raw = read_json(out / 'game/raw.json')
        if raw.get('sourceSha256') != source_before['stem-lead.wav']:
            raise RuntimeError('GAME raw sourceSha256 does not match stem-lead.wav')
        if (raw.get('language'), raw.get('steps'), raw.get('thresholds'), raw.get('maxChunkSeconds')) != ('zh', 8, [.2, .2], 30):
            raise RuntimeError('GAME raw run settings differ from the held protocol')
        project = read_json(job / 'project.json')
        notes, details, native = notation(stem, out / 'fcpe/vocals-fcpe.npz', raw, project)
        audit = {'version': GAME_VERSION, 'candidate': CANDIDATE_VERSION, 'protocol': PROTOCOL, 'arm': 'B',
                 'inference': {k: v for k, v in raw.items() if k not in ('events', 'segments')},
                 'lyricsProvided': False, 'manualNoteEdits': 0, 'referenceNotesUsed': False,
                 'rawEvents': len(raw['events']), 'scoreNotes': len(notes), 'notationVersion': details['version'],
                 'contour': 'fcpe/vocals-fcpe.npz (recomputed on stem-lead.wav)'}
        write_json(out / 'score-evidence.json', {'summary': audit, 'details': details})
        write_json(out / 'game-raw-project.json', candidate_project(project, native, {**audit, 'raw': True}, spec['jobId']))
        write_json(out / 'project.json', candidate_project(project, notes, audit, spec['jobId']))
        receipt['counts'] = {'rawEvents': len(raw['events']), 'scoreNotes': len(notes),
                             'formalARawEvents': project['source']['analysis']['game']['rawEvents'],
                             'formalAScoreNotes': len(lead_part(project)['notes'])}
        status = 'complete'
    except BaseException as error:  # keep the partial candidate and the full trace
        receipt['errors'].append({'error': repr(error), 'traceback': traceback.format_exc()})
        if isinstance(error, KeyboardInterrupt):
            raise
    finally:
        receipt['status'] = status
        receipt['finishedUtc'] = now()
        receipt['sourceAfter'] = {name: sha256(job / name) for name in spec['baselineSha256']} | {'stem-lead.wav': sha256(stem)}
        receipt['sourceUntouched'] = receipt['sourceAfter'] == source_before
        receipt['outputs'] = {str(p.relative_to(out)): sha256(p) for p in sorted(out.rglob('*'))
                              if p.is_file() and not p.name.startswith('receipt.json')}
        write_json(out / 'receipt.json', receipt)
        (out / 'receipt.json.partial').unlink(missing_ok=True)
    return receipt


def native_from_raw(raw: dict, project: dict) -> list[dict]:
    grid = project['source']['analysis']['rhythm']
    origin, spb = grid['offsetSeconds'], 60 / grid['bpm']
    return [dict(id=f'game-{i}', midi=e['midi'], start=(e['start'] - origin) / spb,
                 duration=(e['end'] - e['start']) / spb) for i, e in enumerate(raw['events'])]


def verify_b(freeze: dict, jobs: Path, song: str, output: Path | None) -> dict:
    """Offline reading check of an existing B run against its formal A; no inference."""
    spec, job = song_job(freeze, jobs, song)
    out = resolve_outputs(freeze, output) / song / 'B'
    required = ['receipt.json', 'project.json', 'game-raw-project.json', 'game/raw.json', 'score-evidence.json',
                'fcpe/vocals-fcpe.npz']
    missing = [name for name in required if not (out / name).is_file()]
    if missing:
        raise SystemExit(f'{song}: B outputs missing {missing}')
    receipt, raw = read_json(out / 'receipt.json'), read_json(out / 'game/raw.json')
    formal, candidate = read_json(job / 'project.json'), read_json(out / 'project.json')
    raw_project = read_json(out / 'game-raw-project.json')
    a_notes, b_notes = lead_part(formal)['notes'], lead_part(candidate)['notes']
    settings = {k: raw.get(k) for k in ('language', 'steps', 'thresholds', 'maxChunkSeconds', 'startSeconds')}
    settings |= {'seconds': raw.get('seconds'), 'sourceAudio': Path(raw.get('sourceAudio', '')).name,
                 'sourceSha256MatchesStem': raw.get('sourceSha256') == sha256(job / 'stem-lead.wav')}
    receipt_check = {'status': receipt.get('status'), 'complete': receipt.get('status') == 'complete',
                     'freezeSha256': receipt.get('freeze', {}).get('sha256'),
                     'freezeMatches': receipt.get('freeze', {}).get('sha256') == freeze['sha256'],
                     'gitHead': receipt.get('gitHead'), 'gitDirtyServer': receipt.get('gitDirtyServer'),
                     'sourceUntouched': receipt.get('sourceUntouched'),
                     'outputHashesMatch': bool(receipt.get('outputs')) and all(
                         sha256(out / name) == digest for name, digest in receipt['outputs'].items())}
    result = {'song': song, 'jobId': spec['jobId'], 'createdUtc': now(), 'protocol': PROTOCOL, 'offline': True,
              'checkout': str(ROOT), 'freeze': {'path': str(freeze['path']), 'sha256': freeze['sha256']},
              'receipt': receipt_check, 'settings': settings, 'projects': compare_projects(formal, candidate),
              'rawNotes': compare_notes(lead_part(raw_project)['notes'], native_from_raw(raw, formal)),
              'contour': contour_report(job / 'multi-source-models/vocals-fcpe.npz', out / 'fcpe/vocals-fcpe.npz'),
              'aWindows': window_report(a_notes, spec.get('windows', [])),
              'bWindows': window_report(b_notes, spec.get('windows', [])),
              'onsets': onset_report(a_notes, b_notes),
              'counts': {'aRawEvents': len(read_json(job / 'game/raw.json')['events']), 'aScoreNotes': len(a_notes),
                         'bRawEvents': len(raw['events']), 'bScoreNotes': len(b_notes)}}
    result['checks'] = {
        'receiptComplete': receipt_check['complete'], 'freezeMatches': receipt_check['freezeMatches'],
        'sourceUntouched': bool(receipt_check['sourceUntouched']), 'outputHashesMatch': receipt_check['outputHashesMatch'],
        'settingsHeld': settings['language'] == 'zh' and settings['steps'] == 8 and settings['thresholds'] == [.2, .2]
                        and settings['maxChunkSeconds'] == 30 and settings['startSeconds'] == 0,
        'sourceShaMatchesStem': settings['sourceSha256MatchesStem'],
        'nonLeadPartsIdentical': result['projects']['nonLeadPartsIdentical'],
        'gridKeyTempoChordsHeld': all((result['projects']['rhythmGrid'], result['projects']['tempo'],
                                       result['projects']['key'], result['projects']['timeSignature'], result['projects']['chords'])),
        'rawNotesMatchRaw': result['rawNotes']['identical'],
        'contourRecomputed': result['contour']['sameFrameTimes'] and not result['contour']['contoursIdentical'],
    }
    result['verdict'] = 'pass' if all(result['checks'].values()) else 'fail'
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('command', choices=('replay-a', 'run-b', 'verify-b'))
    parser.add_argument('--freeze', type=Path, required=True, help='protocol FREEZE.json')
    parser.add_argument('--expected-freeze-sha', default='', help='required sha256 of the freeze file')
    parser.add_argument('--jobs', type=Path, required=True, help='directory holding frozen job folders by id')
    parser.add_argument('--song', action='append', required=True, metavar='KEY', help='freeze.songs key (repeatable)')
    parser.add_argument('--output', type=Path, help='output base; defaults to the freeze directory')
    args = parser.parse_args(argv)
    freeze = load_freeze(args.freeze, args.expected_freeze_sha)
    unknown = [song for song in args.song if song not in freeze['data']['songs']]
    if unknown:
        raise SystemExit(f'BLOCKED: songs not in freeze: {unknown}')
    os.chdir(ROOT)
    failed = False
    for song in args.song:
        if args.command == 'replay-a':
            result = replay_a(freeze, args.jobs, song, args.output)
            summary = {'identical': result['identical'], 'score': result['scoreNotes']['actual'],
                       'raw': result['rawNotes']['actual']}
            failed |= not result['identical']
        elif args.command == 'run-b':
            result = run_b(freeze, args.jobs, song, args.output)
            summary = {'status': result['status'], 'untouched': result['sourceUntouched'], 'counts': result.get('counts'),
                       'errors': [e['error'] for e in result['errors']]}
            failed |= result['status'] != 'complete'
        else:
            result = verify_b(freeze, args.jobs, song, args.output)
            contour = result['contour']
            summary = {'verdict': result['verdict'], 'checks': result['checks'], 'counts': result['counts'],
                       'contour': {k: contour[k] for k in ('sameFrameTimes', 'contoursIdentical', 'medianAbsCentDifference')},
                       'onsets': result['onsets']}
            failed |= result['verdict'] != 'pass'
        print(song, json.dumps(summary, ensure_ascii=False), flush=True)
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
