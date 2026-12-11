"""Lead identity disputes (competing line): synthetic evidence only, no recordings, models or references."""
import copy
import inspect
import json

import numpy as np
import pytest

from server import lead_competition as module
from server import lead_ownership
from server.lead_competition import (EVIDENCE_FILE, LIMITS, PART_ID, REASON, VERSION, attach_lead_identity_disputes,
                                     detect_disputes)
from server.lead_ownership import StemLines, attach_lead_ownership, detect_ownership, load_ownership_evidence
from server.lead_phrase_review import attach_lead_phrase_review
from server.storage import Cancelled
from tests.test_lead_ownership import LOUD, QUIET, backing_sings, levels, song, span, tone

WRITTEN, OTHER = 60, 65


def reader(evidence, lead=None, vocals=None, backing=None, mix=None):
    """Harmonic-line answers as {note index: {pitch: fraction}}; unlisted pitches are absent."""
    answers = {'lead': lead or {}, 'vocals': vocals or {}, 'backing': backing or {}, 'mix': mix or {}}
    starts = np.asarray([row['sourceStartSeconds'] for row in evidence['timing']])

    def read(branch, start, end, midi, gate):
        fraction = answers[branch].get(int(np.argmin(np.abs(starts - start))), {}).get(midi, 0.)
        return {'state': 'yes' if fraction >= .5 else 'no' if fraction <= .2 else 'unknown', 'fraction': fraction}
    return read


def shared(count=8, indices=None, **kwargs):
    """Both branches sound; the backing branch sings the written line on the listed notes."""
    project, evidence = song(count=count, midi=WRITTEN, **kwargs)
    indices = range(count) if indices is None else indices
    levels(evidence, indices, LOUD, LOUD)
    backing_sings(evidence, indices, midi=WRITTEN)
    return project, evidence, {index: {WRITTEN: 1.} for index in indices}


def other_line(indices, pitch=OTHER):
    return {index: {pitch: 1.} for index in indices}


def test_a_different_line_in_the_lead_branch_over_a_duplicated_written_line_is_listed():
    project, evidence, backing = shared()
    before = copy.deepcopy(project)
    lead = other_line((2, 3, 4, 5))
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert project == before
    assert disputes['version'] == VERSION == 'lead-identity-disputes-1' and disputes['partId'] == PART_ID
    assert disputes['coverage'] == {'totalNotes': 8, 'sharedNotes': 8, 'testedNotes': 8, 'conflictNotes': 4, 'disputedNotes': 4}
    interval, = disputes['intervals']
    assert set(interval) == {'startBeat', 'endBeat', 'startSeconds', 'endSeconds', 'reason', 'noteIds',
                             'leadBranchPitches', 'evidence'}
    assert (interval['startBeat'], interval['endBeat'], interval['reason']) == (6., 10., REASON)
    assert (interval['startSeconds'], interval['endSeconds']) == (2., 4.)  # offset -1 s, 120 BPM
    assert interval['noteIds'] == ['game-2', 'game-3', 'game-4', 'game-5'] and interval['leadBranchPitches'] == [OTHER]
    assert isinstance(interval['evidence'], list) and 1 <= len(interval['evidence']) <= 3
    assert all(isinstance(line, str) and line for line in interval['evidence'])
    assert 'F4' in interval['evidence'][1] and '未核实' in interval['evidence'][2]
    assert diagnostics['claimsSingerIdentity'] is False and diagnostics['modifiesScore'] is False


def test_duplication_alone_is_tested_and_lists_nothing():
    project, evidence, backing = shared()
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, backing=backing))
    # The test ran: an empty list with coverage, not a missing field.
    assert disputes['intervals'] == [] and disputes['coverage']['sharedNotes'] == 8
    assert disputes['coverage']['testedNotes'] == 8 and disputes['coverage']['conflictNotes'] == 0
    assert 'not listed is not accepted' in diagnostics['coverageMeaning']


def test_clean_unison_is_never_a_conflict_even_with_other_pitches_around():
    project, evidence, backing = shared()
    lead = {index: {WRITTEN: 1., OTHER: 1.} for index in range(8)}
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert disputes['intervals'] == [] and disputes['coverage']['conflictNotes'] == 0
    assert diagnostics['unisonNotes'] == 8


def test_another_pitch_alone_or_loudness_alone_lists_nothing():
    lead = other_line(range(8))
    # A different pitch in the lead branch, but the written line is not in the backing branch.
    project, evidence = song(midi=WRITTEN)
    levels(evidence, range(8), LOUD, LOUD)
    disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead))
    assert disputes['intervals'] == [] and disputes['coverage']['sharedNotes'] == 0
    # One backing reading is not duplication.
    backing_sings(evidence, range(8), midi=WRITTEN)
    assert detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead))[0]['coverage']['sharedNotes'] == 0
    # A bare lead with only residue in the backing branch is outside this test, whatever the residue says.
    project, evidence, backing = shared()
    levels(evidence, range(8), LOUD, QUIET)
    disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert disputes['intervals'] == [] and disputes['coverage']['sharedNotes'] == 0


def test_the_other_pitch_must_also_be_in_the_full_vocal_stem():
    project, evidence, backing = shared()
    lead = other_line(range(8))
    disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, backing=backing))
    assert disputes['intervals'] == [] and disputes['coverage']['conflictNotes'] == 0
    # The original mix is reported, never required.
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert len(disputes['intervals']) == 1
    assert diagnostics['intervals'][0]['notes'][0]['alternates'] == [
        {'midi': OTHER, 'leadFraction': 1., 'vocalsFraction': 1., 'mix': 'no'}]


def test_neighbours_and_harmonic_aliases_of_the_written_pitch_are_not_another_line():
    project, evidence, backing = shared()
    for pitch in (WRITTEN - 1, WRITTEN + 1, WRITTEN + 12, WRITTEN - 12, WRITTEN + 19):
        lead = other_line(range(8), pitch)
        disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
        assert disputes['coverage']['conflictNotes'] == 0, pitch
    # Adjacent semitones of one sung pitch are reported as one pitch.
    lead = {index: {64: .6, 65: .9, 66: .6} for index in range(8)}
    disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert disputes['intervals'][0]['leadBranchPitches'] == [65]


def test_a_phrase_needs_three_conflicts_in_one_breath_and_bridges_only_shared_notes():
    project, evidence, backing = shared()
    lead = other_line((2, 3))
    assert detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))[0]['intervals'] == []
    # Two shared notes between conflicts are bridged; three are not.
    lead = other_line((0, 3, 4))
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert [i['noteIds'] for i in disputes['intervals']] == [['game-0', 'game-1', 'game-2', 'game-3', 'game-4']]
    lead = other_line((0, 4, 5))
    disputes, diagnostics = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    assert disputes['intervals'] == [] and diagnostics['conflictNotesNotListed'] == 3
    # A breath is never bridged.
    project, evidence, backing = shared(rest_after=(3,))
    lead = other_line((2, 3, 4, 5))
    assert detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))[0]['intervals'] == []
    # A note that is not shared ends the phrase.
    project, evidence, backing = shared(indices=(0, 1, 3, 4))
    lead = other_line((0, 1, 3, 4))
    assert detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))[0]['intervals'] == []


def test_several_other_pitches_are_reported_sorted_and_bounded():
    project, evidence, backing = shared(count=12)
    lead = {index: {48 + 2 * index if 48 + 2 * index not in (59, 60, 61) else 71: 1.} for index in range(12)}
    disputes, _ = detect_disputes(project, evidence, reader(evidence, lead=lead, vocals=lead, backing=backing))
    pitches = disputes['intervals'][0]['leadBranchPitches']
    assert pitches == sorted(pitches) and 1 <= len(pitches) <= LIMITS['maximumPitches']
    assert all(isinstance(pitch, int) for pitch in pitches)


def test_the_frozen_abstention_does_not_move_and_the_warning_never_refuses():
    project, evidence, backing = shared()
    lead = other_line(range(8))
    lines = reader(evidence, lead=lead, vocals=lead, backing=backing)
    limits = copy.deepcopy(lead_ownership.LIMITS)
    disputes, _ = detect_disputes(project, evidence, lines)
    assert disputes['coverage']['disputedNotes'] == 8
    # Equal branch levels: the owner-specific abstention holds nothing here.
    assert detect_ownership(project, evidence, lines)[0] is None
    assert lead_ownership.LIMITS == limits and LIMITS['sharedFloorDb'] < lead_ownership.LIMITS['suspectMarginDb']
    source = inspect.getsource(module)
    # It never writes the abstention's field or a listener decision, and reads no reference score.
    assert "['leadOwnership']" not in source and 'listener-rejected' not in source and 'score_eval' not in source
    assert 'LISTENER_REASON' not in source and "'reason': REASON" in source
    assert not any(word in source.lower() for word in ('attention', 'newjeans', 'konger'))


def test_a_test_that_cannot_run_leaves_the_field_absent():
    project, evidence, backing = shared()
    for unusable in (None, {**evidence, 'envelopes': {'hop': .01, 'lead': evidence['envelopes']['lead']}}):
        disputes, diagnostics = detect_disputes(project, unusable)
        assert disputes is None and diagnostics['status'] == 'skipped'
    other, _ = song(game_input='/private/path/stem-lead.wav')
    assert detect_disputes(other, evidence)[1]['reason'] == 'GAME did not read the mixed vocal stem'
    assert detect_disputes({'parts': []}, evidence)[0] is None
    # No line reader: the notes are shared at most by weaker evidence and nothing can be tested.
    disputes, _ = detect_disputes(project, evidence)
    assert disputes['intervals'] == [] and disputes['coverage']['testedNotes'] == 0
    json.dumps(disputes, allow_nan=False)


def save_shared_job(directory, project, evidence, other_in_lead, rate=8000):
    """Real audio: the backing branch sings the written pitch throughout; the lead branch sings
    another pitch on the listed notes and the written pitch elsewhere."""
    import soundfile as sf
    (directory / 'game').mkdir()
    (directory / 'backing').mkdir()
    (directory / 'game/score-evidence.json').write_text(json.dumps({'details': {'timing': evidence['timing'], 'chunkSeams': []}}))
    size = int((evidence['timing'][-1]['sourceEndSeconds'] + 1) * rate)
    lead, backing, events = np.zeros(size, dtype='float32'), np.zeros(size, dtype='float32'), []
    for index, row in enumerate(evidence['timing']):
        start, end = row['sourceStartSeconds'], row['sourceEndSeconds']
        cells = slice(int(start * rate), int(start * rate) + len(tone(end - start, WRITTEN)))
        backing[cells] = tone(end - start, WRITTEN)
        lead[cells] = tone(end - start, OTHER if index in other_in_lead else WRITTEN)
        events.append({'start': start, 'end': end, 'midi': WRITTEN, 'midiFloat': float(WRITTEN)})
    (directory / 'game/raw.json').write_text(json.dumps({'sourceAudio': '/private/path/stem-vocals.wav', 'events': events}))
    (directory / 'backing/raw.json').write_text(json.dumps({'sourceAudio': '/private/path/stem-backing.wav', 'events': events}))
    for name, signal in (('stem-lead', lead), ('stem-backing', backing), ('stem-vocals', lead + backing), ('original', lead + backing)):
        sf.write(directory / f'{name}.wav', signal, rate)


def test_the_hook_reads_real_spectra_and_writes_only_its_own_field(tmp_path):
    project, evidence = song(midi=WRITTEN)
    save_shared_job(tmp_path, project, evidence, other_in_lead={2, 3, 4, 5})
    before = copy.deepcopy(project)
    result = attach_lead_identity_disputes(tmp_path, project)
    assert project == before and result['parts'] == before['parts']
    assert set(result['source']['analysis']) - set(before['source']['analysis']) == {'leadIdentityDisputes'}
    disputes = copy.deepcopy(result['source']['analysis']['leadIdentityDisputes'])
    assert [(i['startBeat'], i['endBeat'], i['leadBranchPitches']) for i in disputes['intervals']] == [(6., 10., [OTHER])]
    assert disputes['coverage'] == {'totalNotes': 8, 'sharedNotes': 8, 'testedNotes': 8, 'conflictNotes': 4, 'disputedNotes': 4}
    saved = (tmp_path / EVIDENCE_FILE).read_text(encoding='utf-8')
    assert str(tmp_path) not in saved and '/private/path' not in saved and 'private title' not in saved
    notes = json.loads(saved)['intervals'][0]['notes']
    assert all(note['alternates'][0]['mix'] == 'yes' and note['leadLine']['state'] == 'no' for note in notes)
    # The same notes are not refused by the abstention, and a rerun replaces the field as a whole.
    assert attach_lead_ownership(tmp_path, project) is project
    result['source']['analysis']['leadIdentityDisputes']['intervals'].append('stale')
    assert attach_lead_identity_disputes(tmp_path, result)['source']['analysis']['leadIdentityDisputes'] == disputes
    # Unison everywhere: tested, present and empty.
    clean = tmp_path / 'clean'
    clean.mkdir()
    save_shared_job(clean, project, evidence, other_in_lead=set())
    empty = attach_lead_identity_disputes(clean, project)['source']['analysis']['leadIdentityDisputes']
    assert empty['intervals'] == [] and empty['coverage']['testedNotes'] == 8
    assert len(StemLines(tmp_path).many('lead', *span(evidence, 3), [WRITTEN, OTHER], .01)) == 2
    assert load_ownership_evidence(tmp_path)['envelopes'].keys() >= {'lead', 'backing', 'vocals'}


def test_the_review_hook_carries_both_layers_and_each_fails_alone(tmp_path, monkeypatch):
    project, evidence = song(midi=WRITTEN)
    save_shared_job(tmp_path, project, evidence, other_in_lead={2, 3, 4, 5})
    result = attach_lead_phrase_review(tmp_path, project)
    analysis = result['source']['analysis']
    assert result['parts'] == project['parts'] and 'leadOwnership' not in analysis
    assert analysis['leadIdentityDisputes']['intervals'][0]['noteIds'] == ['game-2', 'game-3', 'game-4', 'game-5']

    def explode(*args):
        raise RuntimeError('bug')
    monkeypatch.setattr(lead_ownership, 'attach_lead_ownership', explode)
    assert attach_lead_phrase_review(tmp_path, project)['source']['analysis']['leadIdentityDisputes'] == analysis['leadIdentityDisputes']
    monkeypatch.setattr(module, 'detect_disputes', explode)
    kept = attach_lead_phrase_review(tmp_path, project)
    assert 'leadIdentityDisputes' not in kept['source']['analysis'] and 'leadPhraseReview' in kept['source']['analysis']

    def cancelled(*args):
        raise Cancelled()
    monkeypatch.setattr(module, 'detect_disputes', cancelled)
    with pytest.raises(Cancelled):
        attach_lead_phrase_review(tmp_path, project)
    # Without saved branches nothing is written at all.
    bare = tmp_path / 'bare'
    bare.mkdir()
    assert attach_lead_identity_disputes(bare, project) is project and not list(bare.iterdir())
