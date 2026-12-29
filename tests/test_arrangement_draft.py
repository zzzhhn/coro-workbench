from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from server import arrangement_draft as draft
from server import pipeline
from server.app import create_app
from server.drum_hits import RATE, STEM_PROPOSAL_VERSION, resolve_hits
from server.game import replace_lead
from server.storage import Cancelled, JobStatus, atomic_json, read_json


def test_arrangement_upload_requires_draft_dependencies_only(tmp_path):
    app = create_app(tmp_path)
    engines = dict.fromkeys(('ffmpeg', 'demucs', 'quality', 'game'), {'ready': True})
    engines.update(basicPitch={'ready': False}, yourMT3={'ready': False})
    with patch('server.config.engine_health', return_value=engines), patch.object(app.state.manager, 'submit') as submit:
        with TestClient(app) as client:
            def send(**options):
                return client.post('/api/analyze', files={'file': ('clip.wav', b'RIFF' + b'0'*80)},
                                   data={'mode': 'arrangement', 'max_seconds': '600'} | options)

            assert send(quality='raw').status_code == 422
            assert send(decoder='standard').status_code == 422
            assert send(verification='sampled').status_code == 422
            assert send(branch_scores='true').status_code == 422
            assert send(mode='multi', decoder='game').status_code == 503
            engines['game'] = {'ready': False}
            assert send().status_code == 503
            submit.assert_not_called()
            engines['game'] = {'ready': True}
            response = send()
            assert response.status_code == 202, response.text
            job_id = response.json()['id']
            submit.assert_called_once_with(job_id)
    request = read_json(tmp_path/job_id/'request.json')
    assert (request['mode'], request['decoder'], request['quality'], request['verification']) == (
        'arrangement', 'game', 'auto', 'full')
    assert request['max_seconds'] == 600


@pytest.fixture
def substitute_models(tmp_path, monkeypatch):
    request = {'id': 'x', 'filename': 'fixture.wav', 'tempo': None, 'mode': 'arrangement',
               'decoder': 'game', 'quality': 'auto', 'verification': 'full'}
    status = JobStatus(tmp_path)
    atomic_json(status.path, {'id': 'x'})
    audio = .1 * np.sin(2*np.pi*220*np.arange(80000)/8000)
    sf.write(tmp_path/'analysis.wav', audio, 8000)
    sf.write(tmp_path/'stem-vocals.wav', audio, 8000)
    monkeypatch.setattr(pipeline, 'decode_audio', lambda directory, request: (12., 10.))
    monkeypatch.setattr(pipeline, 'detect_tempo_and_key', lambda *args: (120., 'C', []))
    monkeypatch.setattr(pipeline.config, 'engine_health', lambda: {})
    conversions = []
    def separate(analysis, directory, status):
        assert analysis == tmp_path/'analysis.wav'
        conversions.append('demucs')
        return {'vocals': tmp_path/'stem-vocals.wav'}
    monkeypatch.setattr(pipeline, 'separate_sources', separate)
    def fit(directory, paths, status):
        assert not paths
        conversions.append('beat')
        atomic_json(directory/'models.json', {'engines': {'rhythm': 'substitute Beat This'}})
        beats = .02 + np.arange(19)/2
        np.savez(directory/'rhythm.npz', beats=beats, downbeats=beats[::4])
        return directory
    monkeypatch.setattr(draft, 'run_quality_models', fit)
    def section(events, directory, grid, duration, check, *, from_stems):
        assert from_stems and not events
        conversions.append('rhythm')
        return ([], {'version': 'stem-rhythm-1', 'bass': {'status': 'insufficient'},
                     'drums': {'status': 'missing'}})
    monkeypatch.setattr(draft, 'resolve_section', section)
    def harmony(directory, events, grid, duration, check):
        conversions.append('harmony')
        return events, [], {'status': 'missing_or_unaligned', 'version': 'accompaniment-segments-1'}
    monkeypatch.setattr(draft, 'resolve_accompaniment', harmony)
    def lead(directory, project, request, status):
        conversions.append('game')
        assert project['originalAudio']['offsetSeconds'] < 0
        notes = [dict(id='g', midi=64, start=3.9, duration=.75, velocity=.7)]
        return replace_lead(project, notes, {'lyricsProvided': False}, request['id'])
    monkeypatch.setattr(draft, 'transcribe_lead', lead)
    def backing(directory, project, request, status):
        conversions.append('kara2')
        project['source']['analysis']['backingHarmony'] = {'status': 'skipped'}
        return project
    monkeypatch.setattr(draft, 'transcribe_backing_line', backing)
    monkeypatch.setattr(draft, 'resolve_foreground', lambda directory, project, request, status: project)
    monkeypatch.setattr(draft, 'finish_phrases', lambda directory, project, status: project)
    monkeypatch.setattr(draft, 'attach_lead_phrase_review', lambda directory, project, status: project)
    def anchors(directory, project, sha):
        assert sha == request.get('uploadSha256')
        return project
    monkeypatch.setattr(draft, 'attach_lead_event_anchors', anchors)
    monkeypatch.setattr(draft, 'attach_vocal_pair_review', anchors)
    return request, status, conversions


def test_worker_recovers_a_short_turn_before_pair_review_and_lyrics(tmp_path, substitute_models, monkeypatch):
    from server.lead_event_anchors import attach_lead_event_anchors
    request, status, _ = substitute_models
    request['uploadSha256'] = 'a' * 64
    monkeypatch.setattr(draft, 'attach_lead_event_anchors', attach_lead_event_anchors)
    notes = [dict(id=f'g{i}', start=4+i, duration=1, midi=64, velocity=.7, origin='transcribed')
             for i in range(2)]
    monkeypatch.setattr(draft, 'transcribe_lead',
                        lambda d, p, req, st: replace_lead(p, notes, {'lyricsProvided': False}, req['id']))
    t = np.arange(150) / 100
    for branch in ('game', 'branch-scores', 'backing'):
        path = tmp_path / branch
        path.mkdir()
        hz = 440 * 2**((np.where((t >= .54) & (t < .74), 61, 64) - 69) / 12)
        np.savez(path / 'vocals-fcpe.npz', time=t, f0=hz, activation=t * 0 + (branch != 'backing'))
    atomic_json(tmp_path / 'game/score-evidence.json', {'details': {'timing': [
        dict(noteId='g1', sourceStartSeconds=.54, sourceEndSeconds=.74, fallback=False),
    ]}})
    seen = []

    def check_bound_pitch(directory, project, *args):
        anchor = project['source']['analysis']['leadEventAnchors']['notes'][0]
        assert anchor['midi'] == project['parts'][0]['notes'][1]['midi'] == 61
        seen.append(anchor['startMs'])
        return project

    monkeypatch.setattr(draft, 'attach_vocal_pair_review', check_bound_pitch)
    monkeypatch.setattr(draft, 'attach_sung_words', check_bound_pitch)
    pipeline.analyze_audio(tmp_path, request, status)
    assert seen == [540, 540]
    evidence = read_json(tmp_path / 'analysis-evidence.json')['rawNoteEventsSeconds']['arrangementDraft']
    assert evidence['repeatedAttackCorrections'] == [
        dict(noteId='g1', midi=64, newMidi=61, startMs=540, endMs=740)
    ]


def test_worker_resolves_waveform_repeats_after_checking_words(tmp_path, substitute_models, monkeypatch):
    from server.lead_event_anchors import attach_lead_event_anchors
    request, status, _ = substitute_models
    request['uploadSha256'] = 'b' * 64
    monkeypatch.setattr(draft, 'attach_lead_event_anchors', attach_lead_event_anchors)
    notes = [dict(id=f'n{i}', midi=58, start=3+i, duration=.5, velocity=.7, origin='transcribed')
             for i in range(3)]
    monkeypatch.setattr(draft, 'transcribe_lead',
                        lambda d, p, req, st: replace_lead(p, notes, {'lyricsProvided': False}, req['id']))
    pulse = np.random.default_rng(2).normal(0, .08, 1800)
    audio = np.zeros(80000)
    for i in range(3):
        at = 12000 + 4000*i
        audio[at:at+len(pulse)] = pulse * .6**i
    sf.write(tmp_path/'stem-vocals.wav', audio, 8000)
    audio[16000:] = 0
    sf.write(tmp_path/'stem-lead.wav', audio, 8000)
    (tmp_path/'game').mkdir()
    atomic_json(tmp_path/'game/score-evidence.json', {'details': {'timing': [
        dict(noteId=f'n{i}', sourceStartSeconds=1.5+i*.5, sourceEndSeconds=1.75+i*.5, fallback=False)
        for i in range(3)
    ]}})
    def words(directory, project, *args):
        assert len(project['parts'][0]['notes']) == 3
        return project
    monkeypatch.setattr(draft, 'attach_sung_words', words)
    pipeline.analyze_audio(tmp_path, request, status)
    proof = read_json(tmp_path/'analysis-evidence.json')['rawNoteEventsSeconds']['arrangementDraft']
    assert [row['noteId'] for row in proof['leadAttackRefinements']] == ['n1', 'n2']
    assert [n['id'] for n in read_json(tmp_path/'project.json')['parts'][0]['notes']] == ['n0']


def test_worker_builds_draft_with_missing_optional_layers(tmp_path, substitute_models):
    request, status, conversions = substitute_models
    project = pipeline.analyze_audio(tmp_path, request, status)
    analysis = project['source']['analysis']
    assert conversions == ['demucs', 'beat', 'rhythm', 'harmony', 'game', 'kara2']
    assert project['originalAudio']['duration'] == 12
    assert project['originalAudio']['offsetSeconds'] == pytest.approx(-1.98)
    assert project['measures'] == 6
    assert project['chords'] == []
    assert [part['id'] for part in project['parts']] == ['game-vocals']
    assert 'YourMT3' not in project['source']['engine']
    assert 'Basic Pitch' not in project['source']['engine']
    assert 'GAME Medium 8 steps' in project['source']['engine']
    assert analysis['quality']['instrumentalCueStatus'] == 'insufficient'
    assert analysis['quality']['arrangementDraftVersion'] == draft.VERSION
    assert 'drumHitVersion' not in analysis['quality']
    assert read_json(tmp_path/'analysis-evidence.json')['mode'] == 'arrangement'
    assert read_json(tmp_path/'quality-evidence.json')['arrangementDraft']['claimsMusicalCorrectness'] is False
    assert not (tmp_path/'raw-project.json').exists()


def test_draft_without_a_vocal_does_not_promote_another_part(tmp_path, substitute_models, monkeypatch):
    request, status, conversions = substitute_models
    notes = [dict(id='spoken', midi=64, vocalDelivery='spoken', start=0, duration=1, velocity=.6)]
    monkeypatch.setattr(draft, 'transcribe_lead', lambda d, p, r, s: replace_lead(p, notes, {}, r['id'], raw=True))
    with pytest.raises(ValueError, match='未检出有明确音高的主旋律'):
        pipeline.analyze_audio(tmp_path, request, status)
    assert 'kara2' not in conversions
    assert not (tmp_path/'project.json').exists()


def test_cancelled_draft_propagates_to_worker(tmp_path, substitute_models, monkeypatch):
    request, status, _ = substitute_models
    def cancel(*args):
        raise Cancelled()
    monkeypatch.setattr(draft, 'resolve_accompaniment', cancel)
    with pytest.raises(Cancelled):
        pipeline.analyze_audio(tmp_path, request, status)
    assert not (tmp_path/'project.json').exists()


def test_drum_stem_inputs_are_observed_attacks_not_grid_ticks(tmp_path):
    elapsed = (.4, 1.2, 2.4)
    time = np.arange(round(RATE * .18))/RATE
    kick = .75*np.sin(2*np.pi*58*time)*np.exp(-24*time)
    audio = np.zeros(4*RATE)
    for onset in elapsed:
        frame = round(onset*RATE)
        audio[frame:frame+len(kick)] = kick
    path: Path = tmp_path/'drums.wav'
    sf.write(path, audio, RATE)
    events, audit = resolve_hits([], path, from_stem=True)
    assert audit['status'] == 'measured'
    assert audit['claimsInstrumentTruth'] is False
    assert audit['proposalVersion'] == STEM_PROPOSAL_VERSION
    assert [e['midi'] for e in events] == [36, 36, 36]
    assert [e['start'] for e in events] == pytest.approx(elapsed, abs=.025)
    assert resolve_hits([], path)[0] == []
    sf.write(path, np.zeros(4*RATE), RATE)
    assert resolve_hits([], path, from_stem=True)[0] == []


def test_draft_keeps_quantized_measured_rhythm_and_separate_role_receipts(tmp_path, substitute_models, monkeypatch):
    from server import pipeline_manifest
    request, status, _ = substitute_models
    bass = dict(start=.5, end=1., midi=43, velocity=.8, program=33, isDrum=False)
    hit = dict(start=1.02, end=1.03, midi=36, velocity=.9, program=128, isDrum=True)
    section = {'version': 'stem-rhythm-1',
               'bass': {'status': 'measured', 'used': True, 'version': 'periodic-bass-1', 'periodicShare': .89},
               'drums': {'status': 'measured', 'used': True, 'version': 'stem-kit-hits-1', 'withheld': [],
                         'proposalVersion': STEM_PROPOSAL_VERSION}}
    monkeypatch.setattr(draft, 'resolve_section', lambda *args, **kwargs: ([bass, hit], section))
    chord = {'start': 4, 'duration': 3, 'symbol': 'G', 'pitches': [55, 59, 62]}
    monkeypatch.setattr(draft, 'resolve_accompaniment',
                        lambda directory, events, *args: (events, [chord], {
                            'version': 'accompaniment-segments-1', 'coverage': .8}))
    project = pipeline.analyze_audio(tmp_path, request, status)
    assert project['chords'] == [chord]
    roles = {part['role']: part for part in project['parts']}
    assert roles['bass']['notes'][0]['midi'] == 43
    assert roles['percussion']['notes'][0]['midi'] == 36
    assert roles['percussion']['stemUrl'].endswith('/stem-drums.wav')
    assert all('YourMT3' not in part['instrument'] for part in project['parts'])
    quality = project['source']['analysis']['quality']
    assert quality['bassLineVersion'] == 'periodic-bass-1'
    assert quality['accompanimentHarmonyVersion'] == 'accompaniment-segments-1'
    manifest = pipeline_manifest.build_manifest(tmp_path, request, project)
    assert manifest['outputs']['arrangementDraft']['drumProposalVersion'] == STEM_PROPOSAL_VERSION
    assert not {'multi', 'source-check', 'transcribing'}.intersection(
        stage['stage'] for stage in manifest['timeline'])


def test_draft_game_uses_eight_steps_and_skips_optional_no_lyrics_audits(tmp_path, monkeypatch):
    from server import game, singing_evidence, singing_pipeline

    (tmp_path/'stem-vocals.wav').touch()
    project = {'parts': [], 'measures': 5, 'key': 'C', 'source': {
        'engine': 'Arrangement draft / Beat This! final0',
        'analysis': {'rhythm': {'bpm': 120, 'offsetSeconds': 0}},
    }}
    request = {'id': 'x', 'mode': 'arrangement'}
    status = JobStatus(tmp_path)
    atomic_json(status.path, {'id': 'x'})
    monkeypatch.setattr(game, 'runtime_health', lambda: {'ready': True})
    commands = []
    def run(command, log, status):
        commands.append(command)
        if '--steps' in command:
            atomic_json(tmp_path/'game'/'raw.json', {'events': [{'start': 0.2, 'end': 0.6, 'midi': 60}]})
    monkeypatch.setattr(game, 'run_helper', run)
    monkeypatch.setattr(game.config, 'binary', lambda name: name)
    monkeypatch.setattr(game.subprocess, 'check_output', lambda command: b'\0' * 8)
    monkeypatch.setattr(game, 'save_vocal_evidence', lambda *args: pytest.fail('Ran optional full vocal audits'))
    monkeypatch.setattr(singing_evidence, 'acoustic_evidence', lambda *args: {})
    monkeypatch.setattr(singing_pipeline, 'build_singing_notes', lambda *args, **kwargs: (
        [dict(id='game-0', midi=60, start=.4, duration=.8, velocity=.7)], {'version': 'test'}))

    result = game.transcribe_lead(tmp_path, project, request, status)
    assert commands[0][commands[0].index('--steps') + 1] == '8'
    assert '--skip-voice-verification' in commands[1]
    assert result['source']['analysis']['game']['vocalEvidence']['align']['status'] == 'skipped'
    assert read_json(tmp_path/'game-raw-project.json')['parts'][0]['notes'][0]['midi'] == 60


def test_mixed_contour_follows_the_game_job(tmp_path):
    from server.lead_phrase_review import mixed_vocal_contour
    assert mixed_vocal_contour(tmp_path) is None
    for folder, val in [('game',1),('quality-models',2),('multi-source-models',3)]:
        d = tmp_path / folder
        d.mkdir()
        np.savez(d/'vocals-fcpe.npz', time=[0.], f0=[val], activation=[.9])
        assert mixed_vocal_contour(tmp_path)['f0'].tolist() == [val]
