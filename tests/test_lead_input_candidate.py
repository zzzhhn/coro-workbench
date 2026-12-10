import hashlib
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/lead-input-candidate.py'
spec = importlib.util.spec_from_file_location('lead_input_candidate', SCRIPT)
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)

JOB = 'a' * 32


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def make_freeze(directory: Path, **overrides) -> Path:
    songs = {name: {'jobId': JOB, 'baselineSha256': {'project.json': 'b' * 64}} for name in ('one', 'two')}
    freeze = {'protocol': candidate.PROTOCOL, 'songs': songs, **overrides}
    path = directory / 'FREEZE.json'
    path.write_text(json.dumps(freeze))
    return path


def write(path: Path, value) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value))
    return path


def note(nid, midi, start, duration=1.0):
    return {'id': nid, 'midi': midi, 'start': start, 'duration': duration, 'velocity': .7, 'origin': 'transcribed'}


def project(notes, grid, *, lead_name='主唱 · GAME Medium', parts=None):
    return {'version': 1, 'tempo': grid['bpm'], 'timeSignature': [4, 4], 'key': 'F', 'measures': 4,
            'chords': [], 'parts': parts or [
                {'id': 'game-vocals', 'name': lead_name, 'role': 'lead', 'instrument': 'GAME Medium', 'notes': notes},
                {'id': 'piano', 'role': 'instrument', 'notes': [note('p0', 60, 0)]}],
            'source': {'analysis': {'rhythm': grid}}}


GRID = {'bpm': 100., 'offsetSeconds': -2.}


def make_run(base: Path, *, b_midis=(60, 62), contour=True) -> Path:
    job = base / 'jobs' / JOB
    formal = project([note('game-0', 60, 0.), note('game-1', 62, 1.)], GRID)
    write(job / 'project.json', formal)
    raw = {'language': 'zh', 'steps': 8, 'thresholds': [.2, .2], 'maxChunkSeconds': 30, 'startSeconds': 0,
           'seconds': 4., 'sourceAudio': str(job / 'stem-lead.wav'),
           'sourceSha256': '0' * 64,
           'events': [{'midi': midi, 'start': 2. + i, 'end': 3. + i} for i, midi in enumerate(b_midis)]}
    write(job / 'game/raw.json', {'events': [{'midi': 60, 'start': 2., 'end': 3.}]})
    write(job / 'game-raw-project.json', project([note('game-0', 60, 2.0)], GRID))
    (job / 'stem-lead.wav').write_bytes(b'lead')
    out = base / 'one' / 'B'
    (out / 'fcpe').mkdir(parents=True)
    if contour:
        np.savez(out / 'fcpe/vocals-fcpe.npz', time=np.arange(4, dtype=float), f0=np.ones(4), activation=np.ones(4))
        (job / 'multi-source-models').mkdir(parents=True, exist_ok=True)
        np.savez(job / 'multi-source-models/vocals-fcpe.npz', time=np.arange(4, dtype=float), f0=np.full(4, 2.), activation=np.ones(4))
    raw['sourceSha256'] = digest(job / 'stem-lead.wav')
    write(out / 'game/raw.json', raw)
    b_notes = [note(f'game-{i}', midi, float(i)) for i, midi in enumerate(b_midis)]
    write(out / 'project.json', project(b_notes, GRID))
    write(out / 'game-raw-project.json', project(candidate.native_from_raw(raw, project([], GRID)), GRID))
    write(out / 'score-evidence.json', {'summary': {'rawEvents': len(raw['events'])}})
    outputs = {str(p.relative_to(out)): digest(p) for p in out.rglob('*')
               if p.is_file() and not p.name.startswith(('receipt', 'verify'))}
    write(out / 'receipt.json', {'status': 'complete', 'freeze': {'sha256': digest(base / 'FREEZE.json')},
                                 'sourceUntouched': True, 'gitHead': 'x', 'gitDirtyServer': '', 'outputs': outputs})
    return out


def test_freeze_requires_the_expected_sha(tmp_path):
    freeze = make_freeze(tmp_path)
    with pytest.raises(SystemExit, match='expected'):
        candidate.load_freeze(freeze, '')
    with pytest.raises(SystemExit, match='!='):
        candidate.load_freeze(freeze, '0' * 64)
    loaded = candidate.load_freeze(freeze, digest(freeze))
    assert loaded['sha256'] == digest(freeze) and loaded['path'] == freeze.resolve()


def test_missing_freeze_blocks(tmp_path):
    with pytest.raises(SystemExit, match='missing'):
        candidate.load_freeze(tmp_path / 'nope.json', 'a' * 64)


@pytest.mark.parametrize('mutation, message', [
    ({'protocol': 'other'}, 'protocol'),
    ({'songs': {}}, 'no songs'),
    ({'songs': {'../evil': {'jobId': JOB, 'baselineSha256': {'p': 'a' * 64}}}}, 'unsafe song key'),
    ({'songs': {'one': {'jobId': 'short', 'baselineSha256': {'p': 'a' * 64}}}}, 'jobId'),
    ({'songs': {'one': {'jobId': JOB, 'baselineSha256': {'p': 'zz'}}}}, 'baselineSha256'),
    ({'songs': {'one': {'jobId': JOB, 'baselineSha256': {}}}}, 'baselineSha256'),
])
def test_freeze_rejects_malformed_content(tmp_path, mutation, message):
    freeze = make_freeze(tmp_path)
    data = json.loads(freeze.read_text())
    data.update(mutation)
    freeze.write_text(json.dumps(data))
    with pytest.raises(SystemExit, match=message):
        candidate.load_freeze(freeze, digest(freeze))


def test_song_job_enforces_parent_and_hashes(tmp_path):
    freeze_path = make_freeze(tmp_path)
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    job = tmp_path / 'jobs' / JOB
    write(job / 'project.json', {'x': 1})
    with pytest.raises(SystemExit, match='!='):
        candidate.song_job(loaded, tmp_path / 'jobs', 'one')
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256']['project.json'] = digest(job / 'project.json')
    freeze_path.write_text(json.dumps(data))
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    assert candidate.song_job(loaded, tmp_path / 'jobs', 'one')[1] == job
    with pytest.raises(SystemExit, match='outside|missing'):
        candidate.song_job(loaded, tmp_path / 'jobs', 'two') if False else candidate.song_job(loaded, tmp_path, 'one')


def test_output_base_defaults_to_freeze_parent(tmp_path):
    freeze_path = make_freeze(tmp_path)
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    assert candidate.resolve_outputs(loaded, None) == tmp_path.resolve()
    assert candidate.resolve_outputs(loaded, tmp_path / 'out') == (tmp_path / 'out').resolve()


def test_run_b_refuses_existing_receipt(tmp_path, monkeypatch):
    freeze_path = make_freeze(tmp_path)
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    job = tmp_path / 'jobs' / JOB
    (job / 'stem-lead.wav').parent.mkdir(parents=True)
    (job / 'stem-lead.wav').write_bytes(b'lead')
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256'] = {'stem-lead.wav': digest(job / 'stem-lead.wav')}
    freeze_path.write_text(json.dumps(data))
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    (tmp_path / 'one/B').mkdir(parents=True)
    (tmp_path / 'one/B/receipt.json').write_text('{}')
    with pytest.raises(SystemExit, match='refusing to overwrite'):
        candidate.run_b(loaded, tmp_path / 'jobs', 'one', None)
    assert json.loads((tmp_path / 'one/B/receipt.json').read_text()) == {}


def test_compare_notes_flags_any_difference():
    same = candidate.compare_notes([note('a', 60, 1.)], [note('a', 60, 1.)])
    assert same['identical'] and same['expected'] == same['actual'] == 1
    changed = candidate.compare_notes([note('a', 60, 1.)], [note('a', 61, 1.)])
    assert not changed['identical'] and changed['firstMismatches'][0]['index'] == 0
    assert not candidate.compare_notes([note('a', 60, 1.)], [])['identical']


def test_windows_and_onset_report():
    notes = [note('a', 60, 0.), note('b', 62, 1.), note('c', 62, 2.)]
    rows = candidate.window_report(notes, [{'id': 'w', 'kind': 'k', 'startBeat': 0, 'endBeat': 12}, {'id': 'bad'}])
    assert rows == [{'id': 'w', 'kind': 'k', 'notes': 3, 'pitchHistogram': {60: 1, 62: 2}}]
    report = candidate.onset_report(notes, [note('x', 60, 0.), note('y', 62, 1.), note('z', 60, 2.)])
    assert (report['matchedSamePitch'], report['octaveChanged'], report['otherPitchChanged'], report['unmatched']) == (2, 0, 1, 0)


def test_verify_b_passes_offline_and_reports(tmp_path, monkeypatch):
    freeze_path = make_freeze(tmp_path)
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    out = make_run(tmp_path)
    job = tmp_path / 'jobs' / JOB
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256'] = {'project.json': digest(job / 'project.json')}
    freeze_path.write_text(json.dumps(data))
    outputs = {str(p.relative_to(out)): digest(p) for p in out.rglob('*')
               if p.is_file() and not p.name.startswith(('receipt', 'verify'))}
    receipt = json.loads((out / 'receipt.json').read_text())
    receipt.update({'freeze': {'sha256': digest(freeze_path)}, 'outputs': outputs})
    (out / 'receipt.json').write_text(json.dumps(receipt))
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    result = candidate.verify_b(loaded, tmp_path / 'jobs', 'one', None)
    assert result['verdict'] == 'pass', result['checks']
    assert result['checks']['contourRecomputed'] and result['contour']['medianAbsCentDifference'] == pytest.approx(1200)
    assert not (out / 'verify.json').exists()  # Verification is read-only.
    assert result['onsets']['matchedSamePitch'] == 2


def test_verify_b_fails_when_a_held_setting_moves(tmp_path):
    freeze_path = make_freeze(tmp_path)
    out = make_run(tmp_path)
    job = tmp_path / 'jobs' / JOB
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256'] = {'project.json': digest(job / 'project.json')}
    freeze_path.write_text(json.dumps(data))
    raw = json.loads((out / 'game/raw.json').read_text())
    raw['thresholds'] = [.3, .2]
    (out / 'game/raw.json').write_text(json.dumps(raw))
    outputs = {str(p.relative_to(out)): digest(p) for p in out.rglob('*')
               if p.is_file() and not p.name.startswith(('receipt', 'verify'))}
    receipt = json.loads((out / 'receipt.json').read_text())
    receipt.update({'freeze': {'sha256': digest(freeze_path)}, 'outputs': outputs})
    (out / 'receipt.json').write_text(json.dumps(receipt))
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    result = candidate.verify_b(loaded, tmp_path / 'jobs', 'one', None)
    assert result['verdict'] == 'fail' and not result['checks']['settingsHeld']


def test_verify_b_fails_when_output_tampered(tmp_path):
    freeze_path = make_freeze(tmp_path)
    out = make_run(tmp_path)
    job = tmp_path / 'jobs' / JOB
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256'] = {'project.json': digest(job / 'project.json')}
    freeze_path.write_text(json.dumps(data))
    receipt = json.loads((out / 'receipt.json').read_text())
    receipt['freeze'] = {'sha256': digest(freeze_path)}
    (out / 'receipt.json').write_text(json.dumps(receipt))
    (out / 'project.json').write_text((out / 'project.json').read_text() + ' ')
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    result = candidate.verify_b(loaded, tmp_path / 'jobs', 'one', None)
    assert result['verdict'] == 'fail' and not result['checks']['outputHashesMatch']


def test_verify_b_requires_outputs(tmp_path):
    freeze_path = make_freeze(tmp_path)
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    job = tmp_path / 'jobs' / JOB
    project_path = write(job / 'project.json', {})
    data = json.loads(freeze_path.read_text())
    data['songs']['one']['baselineSha256'] = {'project.json': digest(project_path)}
    freeze_path.write_text(json.dumps(data))
    loaded = candidate.load_freeze(freeze_path, digest(freeze_path))
    with pytest.raises(SystemExit, match='missing'):
        candidate.verify_b(loaded, tmp_path / 'jobs', 'one', None)


def test_main_rejects_songs_outside_freeze(tmp_path):
    freeze_path = make_freeze(tmp_path)
    with pytest.raises(SystemExit, match='not in freeze'):
        candidate.main(['verify-b', '--freeze', str(freeze_path), '--expected-freeze-sha', digest(freeze_path),
                        '--jobs', str(tmp_path), '--song', 'three'])
