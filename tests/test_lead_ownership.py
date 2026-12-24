"""Lead ownership abstention: synthetic evidence only, no recordings, models or reference scores."""
import copy
import inspect
import json

import numpy as np
import pytest

from server import lead_ownership as module
from server.lead_ownership import (EVIDENCE_FILE, LIMITS, PART_ID, REASONS, VERSION, StemLines, attach_lead_ownership,
                                   detect_ownership, load_ownership_evidence)
from server.lead_phrase_review import attach_lead_phrase_review
from server.storage import Cancelled

JOB = 'b' * 32
OFFSET, BPM = -1., 120.
SPB = 60 / BPM
QUIET, LOUD = .001, .1          # 40 dB apart
NEAR = .02                      # 14 dB under LOUD


def song(count=8, midi=60, first_beat=4., rest_after=(), game_input='/private/path/stem-vocals.wav'):
    """A written lead line with truthful GAME timing; branch levels are set per test."""
    notes, timing, beat = [], [], first_beat
    for index in range(count):
        start = OFFSET + beat * SPB
        notes.append({'id': f'game-{index}', 'midi': midi, 'start': beat, 'duration': 1., 'velocity': .7,
                      'origin': 'transcribed'})
        timing.append({'noteId': f'game-{index}', 'sourceIds': [f'game-{index}'], 'sourceStartSeconds': start,
                       'sourceEndSeconds': start + SPB})
        beat += 1. + (4. if index in rest_after else 0.)
    project = {'id': JOB, 'title': 'private title', 'tempo': BPM, 'key': 'C', 'measures': 40,
               'parts': [{'id': PART_ID, 'role': 'lead', 'notes': notes},
                         {'id': 'harmony-backing', 'role': 'harmony', 'notes': [{'id': 'b1', 'midi': 60, 'start': 4, 'duration': 4}]}],
               'chords': [], 'source': {'kind': 'audio', 'warnings': [], 'analysis': {
                   'transforms': [], 'rhythm': {'bpm': BPM, 'offsetSeconds': OFFSET},
                   'game': {'inference': {'sourceAudio': game_input}}}},
               'originalAudio': {'duration': 60., 'offsetSeconds': OFFSET, 'tempo': BPM}}
    size = int((timing[-1]['sourceEndSeconds'] + 2) * 100)
    evidence = {'timing': timing, 'backingEvents': [],
                'envelopes': {'hop': .01, 'lead': np.full(size, LOUD), 'backing': np.full(size, QUIET),
                              'vocals': np.full(size, LOUD)}}
    return project, evidence


def span(evidence, index):
    row = evidence['timing'][index]
    return row['sourceStartSeconds'], row['sourceEndSeconds']


def levels(evidence, indices, lead, backing):
    for index in indices:
        start, end = span(evidence, index)
        cells = slice(int(round(start * 100)), int(round(end * 100)))
        evidence['envelopes']['lead'][cells], evidence['envelopes']['backing'][cells] = lead, backing


def backing_sings(evidence, indices, midi=60):
    """GAME, reading the backing stem alone, wrote the same pitch at the same place."""
    for index in indices:
        start, end = span(evidence, index)
        evidence['backingEvents'].append({'start': start, 'end': end, 'midi': midi, 'midiFloat': midi + .2})


def line_reader(evidence, lead=None, backing=None):
    """Harmonic-line answers by note index; unlisted notes are unmeasurable."""
    answers = {'lead': lead or {}, 'backing': backing or {}}
    starts = [row['sourceStartSeconds'] for row in evidence['timing']]

    def read(branch, start, end, midi, gate):
        state = answers[branch].get(int(np.argmin(np.abs(np.asarray(starts) - start))), 'unknown')
        return {'state': state}
    return read


def test_a_bare_lead_is_never_listed_and_the_project_is_not_touched():
    project, evidence = song()
    backing_sings(evidence, range(8))  # even a backing transcription cannot outvote an audible lead
    before = copy.deepcopy(project)
    ownership, diagnostics = detect_ownership(project, evidence, line_reader(evidence, backing=dict.fromkeys(range(8), 'yes')))
    assert ownership is None and project == before
    assert diagnostics['status'] == 'complete' and diagnostics['intervals'] == []
    assert diagnostics['coverage'] == {'totalNotes': 8, 'measuredNotes': 8, 'levelSuspectNotes': 0, 'coreNotes': 0,
                                       'heldNotes': 0, 'coreNotesNotHeld': 0, 'heldBeats': 0}


def test_a_phrase_carried_by_the_backing_branch_is_held_with_its_note_ids():
    project, evidence = song()
    levels(evidence, (2, 3, 4, 5), QUIET, LOUD)
    backing_sings(evidence, (2, 3, 4, 5))
    before = copy.deepcopy(project)
    ownership, diagnostics = detect_ownership(project, evidence)
    assert project == before
    assert ownership == {'version': VERSION, 'partId': PART_ID, 'intervals': [
        {'startBeat': 6., 'endBeat': 10., 'reason': 'backing-dominant', 'noteIds': ['game-2', 'game-3', 'game-4', 'game-5']}]}
    assert diagnostics['coverage']['heldNotes'] == 4 and diagnostics['coverage']['heldBeats'] == 4.
    assert diagnostics['intervals'][0]['pooledMarginDb'] == pytest.approx(40, abs=.1)
    assert diagnostics['modifiesScore'] is False and diagnostics['claimsMusicalCorrectness'] is False


def test_a_spoken_count_in_has_no_pitch_owner_and_cannot_bridge_two_phrases():
    project, evidence = song(count=7)
    levels(evidence, range(7), QUIET, LOUD)
    backing_sings(evidence, range(7))
    notes = project['parts'][0]['notes']
    for n in notes[2:5]:
        n['vocalDelivery'] = 'spoken'
    original = copy.deepcopy(notes)
    result, diagnostic = detect_ownership(project, evidence)
    assert not result and diagnostic['coverage']['coreNotes'] == 4
    assert notes == original
    del notes[2]['vocalDelivery']
    result, _ = detect_ownership(project, evidence)
    assert [group['noteIds'] for group in result['intervals']] == [['game-0', 'game-1', 'game-2']]


def test_loudness_alone_never_holds_a_phrase():
    project, evidence = song()
    levels(evidence, range(8), QUIET, LOUD)
    # 40 dB of backing level, but nothing says the written pitch is what the backing sings.
    ownership, diagnostics = detect_ownership(project, evidence, line_reader(evidence, lead=dict.fromkeys(range(8), 'no')))
    assert ownership is None
    assert diagnostics['coverage']['levelSuspectNotes'] == 8 and diagnostics['coverage']['coreNotes'] == 0
    # A backing event at another pitch is a different line, not ownership of this one.
    backing_sings(evidence, range(8), midi=64)
    assert detect_ownership(project, evidence)[0] is None


def test_a_lead_branch_that_carries_the_written_pitch_keeps_the_phrase():
    project, evidence = song()
    levels(evidence, range(8), QUIET, LOUD)
    backing_sings(evidence, range(8))
    assert detect_ownership(project, evidence)[0] is not None
    reader = line_reader(evidence, lead=dict.fromkeys(range(8), 'yes'), backing=dict.fromkeys(range(8), 'yes'))
    assert detect_ownership(project, evidence, reader)[0] is None


def test_a_moderate_margin_needs_two_backing_readings_and_a_measured_absent_lead_line():
    project, evidence = song()
    levels(evidence, range(8), NEAR, LOUD)
    backing_sings(evidence, range(8))
    absent, heard = dict.fromkeys(range(8), 'no'), dict.fromkeys(range(8), 'yes')
    # One backing reading at 14 dB is a warning at most.
    assert detect_ownership(project, evidence, line_reader(evidence, lead=absent))[0] is None
    # Two readings but the lead line could not be measured: still not enough.
    assert detect_ownership(project, evidence, line_reader(evidence, backing=heard))[0] is None
    ownership, _ = detect_ownership(project, evidence, line_reader(evidence, lead=absent, backing=heard))
    assert [(i['startBeat'], i['endBeat'], i['reason']) for i in ownership['intervals']] == [(4., 12., 'competing-voices')]
    # Under the level floor nothing is listed, however much pitch evidence there is.
    levels(evidence, range(8), LOUD * .5, LOUD)
    assert detect_ownership(project, evidence, line_reader(evidence, lead=absent, backing=heard))[0] is None


def test_isolated_notes_are_not_a_phrase_and_a_breath_is_never_bridged():
    project, evidence = song(rest_after=(3,))
    levels(evidence, (2, 3, 4, 5), QUIET, LOUD)
    backing_sings(evidence, (2, 3, 4, 5))
    # Two core notes on each side of a breath: neither side is a phrase.
    ownership, diagnostics = detect_ownership(project, evidence)
    assert ownership is None and diagnostics['coverage']['coreNotes'] == 4 and diagnostics['coverage']['coreNotesNotHeld'] == 4
    levels(evidence, (6,), QUIET, LOUD)
    backing_sings(evidence, (6,))
    ownership, _ = detect_ownership(project, evidence)
    assert [i['noteIds'] for i in ownership['intervals']] == [['game-4', 'game-5', 'game-6']]


def test_level_suspect_notes_are_bridged_only_between_core_notes_and_only_two_in_a_row():
    project, evidence = song(count=10)
    levels(evidence, range(10), QUIET, LOUD)
    backing_sings(evidence, (0, 1, 4, 5, 9))
    ownership, diagnostics = detect_ownership(project, evidence)
    # 2-3 are bridged between core notes; 6-8 are three in a row, so 9 stays outside.
    assert [i['noteIds'] for i in ownership['intervals']] == [['game-0', 'game-1', 'game-2', 'game-3', 'game-4', 'game-5']]
    assert [n['state'] for n in diagnostics['intervals'][0]['notes']] == ['core', 'core', 'suspect', 'suspect', 'core', 'core']
    # Mostly bridged notes are not a core-carried phrase.
    project, evidence = song(count=7)
    levels(evidence, range(7), QUIET, LOUD)
    backing_sings(evidence, (0, 3, 6))
    assert detect_ownership(project, evidence)[0] is None


def test_the_result_moves_with_the_music_and_has_no_song_or_position_constants():
    project, evidence = song(first_beat=4.)
    later, later_evidence = song(first_beat=204.)
    for target in (evidence, later_evidence):
        levels(target, (1, 2, 3), QUIET, LOUD)
        backing_sings(target, (1, 2, 3))
    first, moved = detect_ownership(project, evidence)[0], detect_ownership(later, later_evidence)[0]
    assert [(i['startBeat'] + 200, i['endBeat'] + 200, i['reason'], i['noteIds']) for i in first['intervals']] == \
        [(i['startBeat'], i['endBeat'], i['reason'], i['noteIds']) for i in moved['intervals']]
    later['title'] = 'another private title'
    assert detect_ownership(later, later_evidence)[0] == moved


def test_the_contract_has_only_the_agreed_fields_and_no_confidence():
    project, evidence = song()
    levels(evidence, range(8), QUIET, LOUD)
    backing_sings(evidence, range(8))
    ownership, diagnostics = detect_ownership(project, evidence)
    assert set(ownership) == {'version', 'partId', 'intervals'} and ownership['version'] == 'lead-ownership-1'
    lead_ids = {note['id'] for note in project['parts'][0]['notes']}
    for interval in ownership['intervals']:
        assert set(interval) == {'startBeat', 'endBeat', 'reason', 'noteIds'}
        assert interval['reason'] in REASONS and 0 <= interval['startBeat'] < interval['endBeat']
        assert interval['noteIds'] and set(interval['noteIds']) <= lead_ids
    text = json.dumps([ownership, diagnostics], ensure_ascii=False, allow_nan=False)
    assert 'confidence' not in text.lower() and 'private' not in text
    assert diagnostics['referenceNotesUsed'] is False and diagnostics['limits'] == LIMITS


def test_missing_or_inapplicable_evidence_abstains_from_abstaining():
    project, evidence = song()
    levels(evidence, range(8), QUIET, LOUD)
    backing_sings(evidence, range(8))
    assert detect_ownership(project, None)[1]['reason'] == 'no saved lead/backing branches'
    assert detect_ownership(project, {**evidence, 'envelopes': {'hop': .01, 'lead': evidence['envelopes']['lead']}})[0] is None
    # Without saved GAME timing there is no sung span to measure.
    ownership, diagnostics = detect_ownership(project, {**evidence, 'timing': ['bad', {'noteId': 'game-0'}]})
    assert ownership is None and diagnostics['coverage']['measuredNotes'] == 0
    # Less evidence never lists more.
    assert detect_ownership(project, {**evidence, 'backingEvents': [None, {'start': 'x'}]})[0] is None
    # A lead that was transcribed from an isolated lead stem is a different question.
    other, _ = song(game_input='/private/path/stem-lead.wav')
    assert detect_ownership(other, evidence)[1] == {**detect_ownership(other, evidence)[1], 'status': 'skipped',
                                                    'reason': 'GAME did not read the mixed vocal stem'}
    assert detect_ownership({'parts': [{'id': 'vocals', 'role': 'lead', 'notes': []}]}, evidence)[0] is None


def tone(seconds, midi, rate=8000, level=.2):
    time = np.arange(int(seconds * rate)) / rate
    hz = 440 * 2 ** ((midi - 69) / 12)
    return (level * sum(np.sin(2 * np.pi * hz * k * time) / k for k in range(1, 5))).astype('float32')


def save_job(directory, project, evidence, sung_by_backing, midi=60, rate=8000):
    """Real audio: the listed notes are a harmonic tone in the backing branch only."""
    import soundfile as sf
    (directory / 'game').mkdir()
    (directory / 'backing').mkdir()
    (directory / 'game/score-evidence.json').write_text(json.dumps({'details': {'timing': evidence['timing'], 'chunkSeams': []}}))
    (directory / 'game/raw.json').write_text(json.dumps({'sourceAudio': '/private/path/stem-vocals.wav', 'events': [
        {'start': row['sourceStartSeconds'], 'end': row['sourceEndSeconds'], 'midi': midi, 'midiFloat': float(midi)}
        for row in evidence['timing']]}))
    size = int((evidence['timing'][-1]['sourceEndSeconds'] + 1) * rate)
    lead, backing, events = np.zeros(size, dtype='float32'), np.zeros(size, dtype='float32'), []
    for index, row in enumerate(evidence['timing']):
        start, end = row['sourceStartSeconds'], row['sourceEndSeconds']
        cells = slice(int(start * rate), int(start * rate) + len(tone(end - start, midi)))
        if index in sung_by_backing:
            backing[cells] = tone(end - start, midi)
            events.append({'start': start, 'end': end, 'midi': midi, 'midiFloat': float(midi)})
        else:
            lead[cells] = tone(end - start, midi)
    (directory / 'backing/raw.json').write_text(json.dumps({'sourceAudio': '/private/path/stem-backing.wav', 'events': events}))
    for name, signal in (('lead', lead), ('backing', backing), ('vocals', lead + backing)):
        sf.write(directory / f'stem-{name}.wav', signal, rate)


def test_harmonic_lines_are_read_from_the_saved_branches(tmp_path):
    project, evidence = song()
    save_job(tmp_path, project, evidence, sung_by_backing={2, 3, 4})
    lines = StemLines(tmp_path)
    start, end = span(evidence, 3)
    assert lines('backing', start, end, 60, .01)['state'] == 'yes'
    assert lines('lead', start, end, 60, .01)['state'] == 'no'
    # A different written pitch is not carried by that same tone.
    assert lines('backing', start, end, 66, .01)['state'] == 'no'
    start, end = span(evidence, 6)
    assert lines('lead', start, end, 60, .01)['state'] == 'yes'
    assert lines('backing', start, end, 60, .01)['state'] == 'no'
    assert lines('lead', start, start + .05, 60, .01)['state'] == 'unknown'
    (tmp_path / 'stem-lead.wav').write_bytes(b'not audio')
    assert lines('lead', start, end, 60, .01) == {'state': 'unknown', 'reason': 'unreadable audio'}
    loaded = load_ownership_evidence(tmp_path)
    assert len(loaded['backingEvents']) == 3 and loaded['envelopes'].keys() >= {'hop', 'backing', 'vocals'}


def test_the_hook_adds_only_ownership_and_writes_path_free_diagnostics(tmp_path):
    project, evidence = song()
    save_job(tmp_path, project, evidence, sung_by_backing={2, 3, 4})
    before = copy.deepcopy(project)
    result = attach_lead_ownership(tmp_path, project)
    assert project == before and result is not project
    assert {k: v for k, v in result.items() if k != 'source'} == {k: v for k, v in before.items() if k != 'source'}
    assert set(result['source']['analysis']) - set(before['source']['analysis']) == {'leadOwnership'}
    assert result['source']['analysis']['leadOwnership'] == {'version': VERSION, 'partId': PART_ID, 'intervals': [
        {'startBeat': 6., 'endBeat': 9., 'reason': 'backing-dominant', 'noteIds': ['game-2', 'game-3', 'game-4']}]}
    saved = (tmp_path / EVIDENCE_FILE).read_text(encoding='utf-8')
    assert str(tmp_path) not in saved and '/private/path' not in saved and 'private title' not in saved
    notes = json.loads(saved)['intervals'][0]['notes']
    assert all(n['owner']['backingLine'] and n['owner']['backingTranscription'] and n['leadLine']['state'] == 'no' for n in notes)


def test_the_hook_leaves_a_project_alone_when_nothing_is_held_or_anything_fails(tmp_path, monkeypatch):
    project, evidence = song()
    assert attach_lead_ownership(tmp_path, project) is project and not list(tmp_path.iterdir())
    save_job(tmp_path, project, evidence, sung_by_backing=set())
    assert attach_lead_ownership(tmp_path, project) is project
    assert json.loads((tmp_path / EVIDENCE_FILE).read_text())['coverage']['heldNotes'] == 0

    def explode(*args):
        raise RuntimeError('detector bug')
    monkeypatch.setattr(module, 'detect_ownership', explode)
    assert attach_lead_ownership(tmp_path, project) is project

    def cancelled(*args):
        raise Cancelled()
    monkeypatch.setattr(module, 'detect_ownership', cancelled)
    with pytest.raises(Cancelled):
        attach_lead_ownership(tmp_path, project)


def test_the_review_hook_carries_ownership_without_changing_any_note(tmp_path, monkeypatch):
    project, evidence = song()
    save_job(tmp_path, project, evidence, sung_by_backing={2, 3, 4})
    result = attach_lead_phrase_review(tmp_path, project)
    analysis = result['source']['analysis']
    assert result['parts'] == project['parts'] and result['chords'] == project['chords']
    assert analysis['leadOwnership']['intervals'][0]['noteIds'] == ['game-2', 'game-3', 'game-4']
    assert analysis['leadPhraseReview']['version'] == 'lead-phrases-1'

    # A broken ownership layer must leave the review exactly as it was built.
    def explode(*args):
        raise RuntimeError('ownership bug')
    monkeypatch.setattr(module, 'attach_lead_ownership', explode)
    kept = attach_lead_phrase_review(tmp_path, project)
    assert 'leadOwnership' not in kept['source']['analysis'] and kept['source']['analysis']['leadPhraseReview'] == analysis['leadPhraseReview']


def test_the_detector_reads_no_reference_score_and_names_no_recording():
    source = inspect.getsource(module)
    assert 'score_eval' not in source and 'reference/' not in source
    assert not any(word in source.lower() for word in ('attention', 'newjeans', 'konger', 'bye'))


def listener(first_bar=2, last_bar=2, ids=('game-0', 'game-1')):
    return {'reason': 'listener-rejected', 'firstBar': first_bar, 'lastBar': last_bar,
            'startBeat': (first_bar - 1) * 4., 'endBeat': last_bar * 4., 'noteIds': list(ids)}


def test_a_rerun_recalculates_automatic_intervals_and_keeps_listener_decisions_verbatim(tmp_path):
    project, evidence = song()
    save_job(tmp_path, project, evidence, sung_by_backing={2, 3, 4})
    stale = {'startBeat': 30., 'endBeat': 34., 'reason': 'competing-voices', 'noteIds': ['game-7']}
    mine, other = listener(), listener(5, 6, ids=('game-6', 'gone-after-edit'))
    project['source']['analysis']['leadOwnership'] = {'version': VERSION, 'partId': PART_ID,
                                                      'intervals': [mine, stale, other]}
    before = copy.deepcopy(project)
    result = attach_lead_ownership(tmp_path, project)
    assert project == before
    automatic = {'startBeat': 6., 'endBeat': 9., 'reason': 'backing-dominant', 'noteIds': ['game-2', 'game-3', 'game-4']}
    # Stale automatic evidence is replaced; both listener decisions survive untouched and in order,
    # including ids that no longer resolve to a note.
    assert result['source']['analysis']['leadOwnership'] == {'version': VERSION, 'partId': PART_ID,
                                                             'intervals': [automatic, mine, other]}
    # Running again is stable: nothing is duplicated or dropped.
    again = attach_lead_ownership(tmp_path, result)
    assert again['source']['analysis']['leadOwnership'] == result['source']['analysis']['leadOwnership']
    assert attach_lead_phrase_review(tmp_path, result)['source']['analysis']['leadOwnership']['intervals'][1:] == [mine, other]
    # The classifier itself never produces a listener decision.
    detected, diagnostics = detect_ownership(project, load_ownership_evidence(tmp_path), StemLines(tmp_path))
    assert {i['reason'] for i in detected['intervals']} <= set(REASONS) and module.LISTENER_REASON not in REASONS
    assert 'listener' not in json.dumps(diagnostics)


def test_listener_decisions_survive_when_nothing_is_held_and_unreadable_ownership_is_left_alone(tmp_path, monkeypatch):
    project, evidence = song()
    save_job(tmp_path, project, evidence, sung_by_backing=set())
    mine = listener()
    stale = {'startBeat': 30., 'endBeat': 34., 'reason': 'backing-dominant', 'noteIds': ['game-7']}
    project['source']['analysis']['leadOwnership'] = {'version': VERSION, 'partId': PART_ID, 'intervals': [stale, mine]}
    result = attach_lead_ownership(tmp_path, project)
    assert result['source']['analysis']['leadOwnership']['intervals'] == [mine]
    # Only stale automatic evidence and nothing held now: the field goes away.
    project['source']['analysis']['leadOwnership']['intervals'] = [stale]
    assert 'leadOwnership' not in attach_lead_ownership(tmp_path, project)['source']['analysis']
    # A future or foreign format is never rewritten, even though it holds a listener decision.
    for foreign in ({'version': 'lead-ownership-2', 'partId': PART_ID, 'intervals': [mine]},
                    {'version': VERSION, 'partId': 'other-part', 'intervals': [mine]}, ['not an object']):
        project['source']['analysis']['leadOwnership'] = foreign
        assert attach_lead_ownership(tmp_path, project) is project
    # A detector that cannot run or fails recalculates nothing.
    project['source']['analysis']['leadOwnership'] = {'version': VERSION, 'partId': PART_ID, 'intervals': [stale, mine]}
    monkeypatch.setattr(module, 'detect_ownership', lambda *args: (None, {'status': 'skipped'}))
    assert attach_lead_ownership(tmp_path, project) is project

    def explode(*args):
        raise RuntimeError('detector bug')
    monkeypatch.setattr(module, 'detect_ownership', explode)
    assert attach_lead_ownership(tmp_path, project) is project
