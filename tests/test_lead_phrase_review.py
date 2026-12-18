"""Warning-only lead phrase review: synthetic evidence only, no recordings or models."""
import copy
import inspect
import json

import numpy as np
import pytest

from server import lead_phrase_review as review_module
from server.lead_phrase_review import (EVIDENCE_FILE, MAX_PHRASES, PART_ID, REASON_CODES, STAGE, VERSION,
                                       attach_lead_phrase_review, load_evidence, review_phrases)
from server.storage import Cancelled

JOB = 'a' * 32
OFFSET, BPM = -1., 120.
SPB = 60 / BPM


def song(count=8, midi=60, beats=1., rest_after=()):
    """Lead notes sung exactly as written, plus a truthful contour for them."""
    notes, timing, events, beat = [], [], [], 4.
    for index in range(count):
        start = OFFSET + beat * SPB
        notes.append({'id': f'game-{index}', 'midi': midi, 'start': beat, 'duration': beats, 'velocity': .7,
                      'origin': 'transcribed'})
        timing.append({'noteId': f'game-{index}', 'sourceIds': [f'game-{index}'], 'sourceStartSeconds': start,
                       'sourceEndSeconds': start + beats * SPB, 'fallback': False, 'vocalPhaseCorrectionSeconds': 0.})
        events.append({'id': f'game-{index}', 'start': start, 'end': start + beats * SPB, 'midi': midi,
                       'midiFloat': float(midi)})
        beat += beats + (4. if index in rest_after else 0.)
    project = {'id': JOB, 'title': 'private title', 'tempo': BPM, 'key': 'C', 'measures': 40,
               'parts': [{'id': PART_ID, 'role': 'lead', 'notes': notes},
                         {'id': 'piano', 'role': 'instrument', 'notes': [{'id': 'p1', 'midi': 48, 'start': 4, 'duration': 4}]}],
               'chords': [], 'source': {'warnings': [], 'analysis': {'transforms': [], 'rhythm': {'bpm': BPM, 'offsetSeconds': OFFSET}}},
               'originalAudio': {'url': f'/api/audio/{JOB}/original.wav', 'duration': 60., 'offsetSeconds': OFFSET, 'tempo': BPM}}
    time = np.arange(0, timing[-1]['sourceEndSeconds'] + 2, .01)
    f0 = np.zeros_like(time)
    for row in timing:
        f0[(time >= row['sourceStartSeconds']) & (time < row['sourceEndSeconds'])] = 440 * 2 ** ((midi - 69) / 12)
    contour = {'time': time, 'f0': f0, 'activation': (f0 > 0).astype(float)}
    return project, {'timing': timing, 'events': events, 'contour': contour}


def retune(evidence, index, semitones):
    row, contour = evidence['timing'][index], evidence['contour']
    mask = (contour['time'] >= row['sourceStartSeconds']) & (contour['time'] < row['sourceEndSeconds'])
    contour['f0'][mask] *= 2 ** (semitones / 12)


def envelope(evidence, level=.1):
    return np.where(evidence['contour']['f0'] > 0, level, 0.)


def test_a_line_that_every_source_agrees_on_lists_nothing_and_reports_full_coverage():
    project, evidence = song()
    review, diagnostics = review_phrases(project, evidence)
    assert review == {'version': VERSION, 'partId': PART_ID, 'phrases': [],
                      'coverage': {'inspectedNotes': 8, 'totalNotes': 8}}
    assert diagnostics['flaggedNotes'] == 0 and diagnostics['modifiesScore'] is False


def test_octave_disagreement_is_one_phrase_on_score_beats_and_original_seconds():
    project, evidence = song()
    for index in (3, 4):
        retune(evidence, index, 12)
    before = copy.deepcopy(project)
    review, diagnostics = review_phrases(project, evidence)
    assert project == before
    assert len(review['phrases']) == 1
    phrase = review['phrases'][0]
    assert phrase['reasonCodes'] == ['octave'] and phrase['id'] == 'lead-phrase-1'
    # The two disputed notes (beats 7-9) plus one sung neighbour on each side.
    assert (phrase['startBeat'], phrase['endBeat']) == (6., 10.)
    assert phrase['startSeconds'] == pytest.approx(OFFSET + 6 * SPB) and phrase['endSeconds'] == pytest.approx(OFFSET + 10 * SPB)
    assert '八度' in phrase['evidence'][0] and '未改谱' in phrase['evidence'][0]
    assert [n['id'] for n in diagnostics['phrases'][0]['notes']] == ['game-2', 'game-3', 'game-4', 'game-5']


def test_the_contract_has_only_the_agreed_fields_and_no_confidence():
    project, evidence = song()
    retune(evidence, 2, 12)
    review, diagnostics = review_phrases(project, evidence)
    assert set(review) == {'version', 'partId', 'phrases', 'coverage'}
    assert set(review['phrases'][0]) == {'id', 'startBeat', 'endBeat', 'startSeconds', 'endSeconds', 'reasonCodes', 'evidence'}
    assert set(review['phrases'][0]['reasonCodes']) <= set(REASON_CODES)
    assert all(isinstance(line, str) and line for line in review['phrases'][0]['evidence'])
    assert 'confidence' not in json.dumps(review, ensure_ascii=False, allow_nan=False).lower()
    # Diagnostics keep raw measurements and an ordering key, explicitly not a confidence.
    json.dumps(diagnostics, ensure_ascii=False, allow_nan=False)
    assert 'not a probability' in diagnostics['orderingKeyMeaning']
    assert all('confidence' not in key.lower() for detail in diagnostics['phrases'] for note in detail['notes']
               for finding in note['findings'] for key in finding)
    assert diagnostics['referenceNotesUsed'] is False and diagnostics['claimsMusicalCorrectness'] is False


def test_missing_evidence_degrades_to_an_honest_empty_review():
    project, _ = song()
    review, diagnostics = review_phrases(project, None)
    assert review['phrases'] == [] and review['coverage'] == {'inspectedNotes': 0, 'totalNotes': 8}
    assert not any(diagnostics['availableEvidence'][k] for k in ('gameTiming', 'vocalContour', 'leadBranch', 'syllableBoundary'))
    # Malformed arrays count as absent rather than raising or inventing findings.
    broken = {'contour': {'time': [0, 0, 1], 'f0': [1, 2], 'activation': [1]}, 'boundary': {'time': 'x'},
              'timing': ['bad', {'noteId': 'game-0'}], 'events': [None], 'envelopes': {}}
    review, _ = review_phrases(project, broken)
    assert review['phrases'] == [] and review['coverage']['inspectedNotes'] == 0


def test_an_unvoiced_contour_is_reported_as_insufficient_evidence_not_as_a_wrong_note():
    project, evidence = song()
    time = evidence['contour']['time']

    def silence(index):
        row = evidence['timing'][index]
        evidence['contour']['activation'][(time >= row['sourceStartSeconds']) & (time < row['sourceEndSeconds'])] = 0.
    silence(4)
    review, diagnostics = review_phrases(project, evidence)
    # One short unverifiable note lowers coverage but is not worth a listed phrase.
    assert review['coverage'] == {'inspectedNotes': 7, 'totalNotes': 8} and review['phrases'] == []
    assert diagnostics['flaggedNotesByReason']['insufficient-evidence'] == 1
    silence(5)
    review, _ = review_phrases(project, evidence)
    assert review['coverage'] == {'inspectedNotes': 6, 'totalNotes': 8}
    assert [p['reasonCodes'] for p in review['phrases']] == [['insufficient-evidence']]
    assert '无法独立核对' in review['phrases'][0]['evidence'][0]


def test_a_louder_backing_branch_marks_voice_identity_only_where_it_dominates():
    project, evidence = song()
    lead, backing = envelope(evidence), envelope(evidence, .005)
    for index in (5, 6):
        row = evidence['timing'][index]
        span = slice(int(row['sourceStartSeconds'] * 100), int(row['sourceEndSeconds'] * 100))
        lead[span], backing[span] = .01, .2
    evidence['envelopes'] = {'hop': .01, 'lead': lead, 'backing': backing}
    review, diagnostics = review_phrases(project, evidence)
    assert [p['reasonCodes'] for p in review['phrases']] == [['voice-identity']]
    assert 'KARA2' in review['phrases'][0]['evidence'][0]
    flagged = [n['id'] for n in diagnostics['phrases'][0]['notes'] if n['findings']]
    assert flagged == ['game-5', 'game-6']


def test_a_non_octave_contour_disagreement_is_an_unstable_target_and_chords_only_add_context():
    project, evidence = song()
    retune(evidence, 3, 4)  # contour hears E where C is written
    plain, _ = review_phrases(project, evidence)
    assert plain['phrases'][0]['reasonCodes'] == ['unstable-target']
    assert '+4.0 半音' in plain['phrases'][0]['evidence'][0] and '和弦' not in plain['phrases'][0]['evidence'][0]
    project['chords'] = [{'start': 4., 'duration': 8., 'symbol': 'E', 'pitches': [52, 56, 59], 'confidence': .9}]
    before = copy.deepcopy(project)
    with_chord, _ = review_phrases(project, evidence)
    assert project == before
    assert with_chord['phrases'][0]['reasonCodes'] == ['unstable-target']
    assert '和弦 E' in with_chord['phrases'][0]['evidence'][0]


def test_an_onset_written_far_from_where_it_was_sung_is_a_timing_reason():
    project, evidence = song()
    evidence['timing'][4]['sourceStartSeconds'] += .12
    review, _ = review_phrases(project, evidence)
    assert [p['reasonCodes'] for p in review['phrases']] == [['timing']]
    assert '120 毫秒' in review['phrases'][0]['evidence'][0] and '偏早' in review['phrases'][0]['evidence'][0]


def test_reattack_needs_both_a_syllable_boundary_and_an_energy_dip_inside_a_long_note():
    project, evidence = song(count=24, beats=2.)
    time = np.arange(0, evidence['contour']['time'][-1], .005)
    edge = np.zeros_like(time)
    for row in evidence['timing']:
        edge[np.abs(time - row['sourceStartSeconds']) < .01] = .1
    middle = evidence['timing'][10]['sourceStartSeconds'] + .5
    edge[np.abs(time - middle) < .01] = .12
    vocals = envelope(evidence)
    evidence.update(boundary={'time': time, 'edge': edge}, envelopes={'hop': .01, 'vocals': vocals.copy()})
    boundary_only, _ = review_phrases(project, evidence)
    assert boundary_only['phrases'] == []
    evidence['envelopes']['vocals'][int(middle * 100) - 2:int(middle * 100) + 2] = .01
    both, _ = review_phrases(project, evidence)
    assert [p['reasonCodes'] for p in both['phrases']] == [['reattack']]
    assert '重新起音' in both['phrases'][0]['evidence'][0]


def test_flagged_notes_group_within_a_breath_and_never_across_one():
    project, evidence = song(count=10, rest_after=(4,))
    for index in (3, 4, 5, 6):
        retune(evidence, index, 12)
    review, diagnostics = review_phrases(project, evidence)
    assert len(review['phrases']) == 2
    spans = sorted((p['startBeat'], p['endBeat']) for p in review['phrases'])
    assert spans[0][1] <= 9. and spans[1][0] >= 13.
    assert sorted(p['id'] for p in review['phrases']) == ['lead-phrase-1', 'lead-phrase-2']
    for detail in diagnostics['phrases']:
        beats = [n['startBeat'] for n in detail['notes']]
        assert beats == sorted(beats) and max(beats) - min(beats) < 4


def test_the_list_is_bounded_ordered_by_priority_and_phrases_do_not_overlap():
    project, evidence = song(count=60, rest_after=set(range(1, 60, 2)))
    for index in range(0, 60, 2):
        retune(evidence, index, 12)
    retune(evidence, 21, 12)  # the one phrase with both notes disputed outranks the single-note ones
    review, diagnostics = review_phrases(project, evidence)
    assert diagnostics['candidatePhrases'] == 30 and len(review['phrases']) == MAX_PHRASES
    keys = [d['orderingKey'] for d in diagnostics['phrases']]
    assert keys[0] == max(keys) and review['phrases'][0]['startBeat'] == project['parts'][0]['notes'][20]['start']
    ordered = sorted(review['phrases'], key=lambda p: p['startBeat'])
    assert all(a['endBeat'] <= b['startBeat'] for a, b in zip(ordered, ordered[1:]))
    assert [int(p['id'].rsplit('-', 1)[1]) for p in ordered] == list(range(1, MAX_PHRASES + 1))


def test_a_project_without_a_game_lead_is_left_alone(tmp_path):
    project = {'id': JOB, 'parts': [{'id': 'vocals', 'role': 'lead', 'notes': []}], 'source': {'analysis': {}}}
    assert review_phrases(project, {})[0] is None
    assert attach_lead_phrase_review(tmp_path, project) is project
    assert not list(tmp_path.iterdir())


class Status:
    def __init__(self, cancelled=False):
        self.cancelled, self.updates = cancelled, []

    def update(self, progress, stage, message):
        self.check_cancelled()
        self.updates.append((progress, stage, message))

    def check_cancelled(self):
        if self.cancelled:
            raise Cancelled()


def save_job(directory, project, evidence, *, lead_stem=False):
    import soundfile as sf
    (directory / 'game').mkdir()
    (directory / 'multi-source-models').mkdir()
    (directory / 'game/score-evidence.json').write_text(json.dumps({'details': {'timing': evidence['timing'], 'chunkSeams': []}}))
    (directory / 'game/raw.json').write_text(json.dumps({'sourceAudio': '/private/path/stem-vocals.wav',
        'events': [{k: v for k, v in e.items() if k != 'id'} for e in evidence['events']]}))
    np.savez_compressed(directory / 'multi-source-models/vocals-fcpe.npz', **evidence['contour'])
    tone = np.repeat(envelope(evidence), 80).astype('float32')
    sf.write(directory / 'stem-vocals.wav', tone, 8000)
    if lead_stem:
        sf.write(directory / 'stem-lead.wav', tone, 8000)
        sf.write(directory / 'stem-backing.wav', tone * .01, 8000)


def test_the_hook_adds_only_the_review_and_writes_path_free_diagnostics(tmp_path):
    project, evidence = song()
    retune(evidence, 3, 12)
    save_job(tmp_path, project, evidence)
    before = copy.deepcopy(project)
    status = Status()
    result = attach_lead_phrase_review(tmp_path, project, status)
    assert project == before
    assert result['parts'] == before['parts'] and result['chords'] == before['chords']
    assert {k: v for k, v in result.items() if k != 'source'} == {k: v for k, v in before.items() if k != 'source'}
    analysis = result['source']['analysis']
    assert set(analysis) - set(before['source']['analysis']) == {'leadPhraseReview', 'quality'}
    assert analysis['leadPhraseReview']['phrases'][0]['reasonCodes'] == ['octave']
    assert analysis['leadPhraseReview']['coverage'] == {'inspectedNotes': 8, 'totalNotes': 8}
    # No isolated lead was saved: the mixed vocal stem is never linked as the lead.
    assert analysis['quality'] == {}
    assert status.updates == [(99, STAGE, '正在整理主旋律疑句（不改动音符）。')]
    saved = (tmp_path / EVIDENCE_FILE).read_text(encoding='utf-8')
    assert str(tmp_path) not in saved and '/private/path' not in saved and 'private title' not in saved
    assert json.loads(saved)['phrases'][0]['notes'][1]['findings'][0]['code'] == 'octave'
    assert json.dumps(analysis['leadPhraseReview'], ensure_ascii=False).count(str(tmp_path)) == 0


def test_isolated_links_are_added_only_for_their_own_saved_branch(tmp_path):
    project, evidence = song()
    save_job(tmp_path, project, evidence, lead_stem=True)
    result = attach_lead_phrase_review(tmp_path, project)
    quality = result['source']['analysis']['quality']
    assert quality == {f'{branch}AudioUrl': f'/api/audio/{JOB}/stem-{branch}.wav' for branch in ('lead', 'backing')}
    assert result['source']['analysis']['leadPhraseReview']['phrases'] == []
    assert load_evidence(tmp_path)['envelopes'].keys() == {'vocals', 'hop', 'lead', 'backing'}
    # An existing link from the identity stage is kept as it is.
    project['source']['analysis']['quality'] = {'leadAudioUrl': 'local:bundle-1', 'backingAudioUrl': 'local:bundle-2'}
    kept = attach_lead_phrase_review(tmp_path, project)
    assert kept['source']['analysis']['quality'] == project['source']['analysis']['quality']
    del project['source']['analysis']['quality']
    (tmp_path / 'stem-backing.wav').unlink()
    (tmp_path / 'stem-backing.wav').symlink_to(tmp_path / 'stem-lead.wav')
    assert 'backingAudioUrl' not in attach_lead_phrase_review(tmp_path, project)['source']['analysis']['quality']


def test_unreadable_evidence_and_internal_errors_never_change_or_fail_the_upload(tmp_path, monkeypatch):
    project, evidence = song()
    save_job(tmp_path, project, evidence)
    (tmp_path / 'multi-source-models/vocals-fcpe.npz').write_bytes(b'not a zip')
    (tmp_path / 'game/score-evidence.json').write_text('{broken')
    (tmp_path / 'stem-vocals.wav').write_bytes(b'not audio')
    result = attach_lead_phrase_review(tmp_path, project)
    assert result['source']['analysis']['leadPhraseReview'] == {
        'version': VERSION, 'partId': PART_ID, 'phrases': [], 'coverage': {'inspectedNotes': 0, 'totalNotes': 8}}
    assert result['parts'] == project['parts']

    def explode(*args):
        raise RuntimeError('detector bug')
    monkeypatch.setattr(review_module, 'review_job', explode)
    assert attach_lead_phrase_review(tmp_path, project) is project


def test_cancellation_is_not_swallowed(tmp_path, monkeypatch):
    project, evidence = song()
    save_job(tmp_path, project, evidence)
    with pytest.raises(Cancelled):
        attach_lead_phrase_review(tmp_path, project, Status(cancelled=True))
    assert not (tmp_path / EVIDENCE_FILE).exists()

    def cancelled(*args):
        raise Cancelled()
    monkeypatch.setattr(review_module, 'review_job', cancelled)
    with pytest.raises(Cancelled):
        attach_lead_phrase_review(tmp_path, project, Status())


def test_the_upload_runs_the_review_after_the_lead_and_backing_are_final():
    from server import arrangement_draft, pipeline
    full = inspect.getsource(pipeline.analyze_audio)
    draft = inspect.getsource(arrangement_draft.transcribe_arrangement_draft)
    review = 'attach_lead_phrase_review(directory, project, status)'
    for source in (full, draft):
        hook = source.index(review)
        assert source.index('transcribe_lead(directory, project, request, status)') < hook
        assert source.index('transcribe_backing_line(directory, project, request, status)') < hook
        assert source.index('resolve_foreground(directory, project, request, status)') < hook
        assert source.index('finish_phrases(directory, project, status)') < hook
    save = '_save_audio_analysis(directory, request, project'
    assert full.index('transcribe_arrangement_draft(directory, project, request') < full.index(save)
    assert full.index(review) < full.rindex(save)
    assert "atomic_json(directory/'project.json', project)" in inspect.getsource(pipeline._save_audio_analysis)
    # The detector itself never imports the acceptance-only reference scorer.
    assert 'score_eval' not in inspect.getsource(review_module)
