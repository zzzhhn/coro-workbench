from copy import deepcopy
import json

import numpy as np
import pytest
import soundfile as sf

from server.lead_onset_preview import FIELD, PART_ID, VERSION, attach_lead_onset_preview


def saved_job(directory, first=60, target=62):
    path = directory / 'game'
    path.mkdir()
    (path / 'score-evidence.json').write_text(json.dumps({'details': {'timing': [{
        'noteId': 'game-0', 'sourceIds': ['game-0'], 'scoreStartSeconds': 1., 'scoreEndSeconds': 1.5,
    }]}}))
    raw = {'sourceAudio': '/original/stem-vocals.wav', 'referenceUsed': False,
           'events': [{'start': 1., 'end': 1.5, 'midi': target}]}
    (path / 'raw.json').write_text(json.dumps(raw))
    time = np.arange(0., 2., .01)
    midi = np.interp(time, [1., 1.01, 1.12], [first, first, target])
    activation = np.where((time >= 1.) & (time <= 1.5), .99, 0.)
    np.savez(path / 'vocals-fcpe.npz', time=time, f0=440*2**((midi-69)/12), activation=activation)
    np.savez(path / 'syllable-boundary.npz', time=time, edge=np.zeros_like(time))
    for branch, rms in (('vocals', .1), ('lead', .09), ('backing', .009)):
        sf.write(directory / f'stem-{branch}.wav', np.full(16000, rms), 8000, subtype='FLOAT')
    return {'tempo': 120., 'source': {'kind': 'audio', 'warnings': ['preserve me'], 'analysis': {
        'rhythm': {'bpm': 120., 'offsetSeconds': 0.}, 'game': {'inference': {'sourceAudio': raw['sourceAudio']}},
    }}, 'parts': [{'id': PART_ID, 'role': 'lead', 'notes': [{'id': 'game-0', 'midi': target, 'start': 2.,
        'duration': 1., 'origin': 'transcribed', 'velocity': .7}]}], 'chords': []}


def test_no_ornament_preview_on_cross_separator_disagreement(tmp_path):
    project=saved_job(tmp_path,60,62)
    assert attach_lead_onset_preview(tmp_path,project)['source']['analysis'].get(FIELD)
    project['source']['analysis']['separatorConflictReview']={'version':'separator-conflict-1','status':'checked','intervals':[[1.1,1.3]]}
    result=attach_lead_onset_preview(tmp_path,project)
    assert FIELD not in result['source']['analysis'] and result['parts']==project['parts']


@pytest.mark.parametrize('first,target,direction', [(60, 62, 'up'), (62, 60, 'down')])
def test_saved_pipeline_inputs_attach_only_rebased_points(tmp_path, first, target, direction):
    project = saved_job(tmp_path, first, target)
    original = deepcopy(project)
    result = attach_lead_onset_preview(tmp_path, project)
    assert project == original
    copy = deepcopy(result)
    preview = copy['source']['analysis'].pop(FIELD)
    assert copy == original
    assert set(preview) == {'version', 'partId', 'gestures'}
    assert preview['version'] == VERSION and preview['partId'] == PART_ID
    gesture, = preview['gestures']
    assert set(gesture) == {'noteId', 'targetMidi', 'startBeat', 'durationBeats', 'direction', 'points'}
    assert gesture['targetMidi'] == target
    assert (gesture['noteId'], gesture['startBeat'], gesture['durationBeats'], gesture['direction']) == ('game-0', 2., 1., direction)
    points = gesture['points']
    assert points[0] == {'seconds': 0., 'cents': (first - target) * 100}
    assert points[-1]['cents'] == 0 and points[-1]['seconds'] < .5
    assert all(a['seconds'] < b['seconds'] for a, b in zip(points, points[1:]))
    assert attach_lead_onset_preview(tmp_path, result) == result


@pytest.mark.parametrize('field,interval', [
    ('leadOwnership', {'reason': 'listener-rejected', 'noteIds': ['other'], 'startBeat': 2.5, 'endBeat': 3.5}),
    ('leadOwnership', {'reason': 'backing-dominant', 'noteIds': ['game-0'], 'startBeat': 5., 'endBeat': 9.}),
    ('leadIdentityDisputes', {'reason': 'competing-line', 'noteIds': ['other'], 'startSeconds': 1.2, 'endSeconds': 1.3}),
])
def test_competing_and_listener_regions_protect_by_id_and_both_clocks(tmp_path, field, interval):
    project = saved_job(tmp_path)
    project = attach_lead_onset_preview(tmp_path, project)
    analysis = project['source']['analysis']
    assert FIELD in analysis
    analysis[field] = {'partId': PART_ID, 'intervals': [interval]}
    updated = attach_lead_onset_preview(tmp_path, project)
    assert FIELD not in updated['source']['analysis']
    assert updated['source']['analysis'][field] == analysis[field]
    assert FIELD in analysis


@pytest.mark.parametrize('mark', [{'origin': 'manual'}, {'ornament': 'trill'}, {'graceBefore': [{'midi': 60, 'slash': True}]}, {'start': 2.125}, {'velocity': 0}])
def test_edited_marked_or_silent_notes_cannot_acquire_preview(tmp_path, mark):
    project = saved_job(tmp_path)
    project['parts'][0]['notes'][0].update(mark)
    assert attach_lead_onset_preview(tmp_path, project) is project


def test_saved_lead_uncertainty_and_unrelated_track_have_different_scope(tmp_path):
    project = saved_job(tmp_path)
    interval = {'partId': 'piano', 'startSeconds': 1., 'endSeconds': 1.5, 'reason': 'unverified'}
    project['source']['analysis']['uncertaintyIntervals'] = [interval]
    assert FIELD in attach_lead_onset_preview(tmp_path, project)['source']['analysis']
    interval['partId'] = 'vocals'
    assert attach_lead_onset_preview(tmp_path, project) is project


@pytest.mark.parametrize('failure', ['low-contrast', 'missing-branch', 'missing-contour', 'onset-edge', 'other-source'])
def test_weak_or_unverified_evidence_cannot_acquire_preview(tmp_path, failure):
    project = saved_job(tmp_path)
    if failure == 'low-contrast':
        sf.write(tmp_path / 'stem-backing.wav', np.full(16000, .075), 8000, subtype='FLOAT')
    if failure == 'missing-branch':
        (tmp_path / 'stem-lead.wav').unlink()
    if failure == 'missing-contour':
        (tmp_path / 'game/vocals-fcpe.npz').unlink()
    if failure == 'onset-edge':
        time = np.arange(0., 2., .01)
        np.savez(tmp_path / 'game/syllable-boundary.npz', time=time, edge=np.ones_like(time))
    if failure == 'other-source':
        project['source']['analysis']['game']['inference']['sourceAudio'] = '/other/stem-lead.wav'
    assert attach_lead_onset_preview(tmp_path, project) is project
