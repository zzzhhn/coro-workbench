from copy import deepcopy

import pytest

from server.separator_ownership import attach


def fixture():
    upload, vocals = 'a' * 64, 'b' * 64
    spans = [('left', 990, 1200), ('inside', 1200, 1550), ('right', 1550, 2010),
             ('same', 3080, 3200), ('ambiguous', 3080, 3200), ('wrong-pitch', 3300, 3670),
             ('boundary', 3750, 4000), ('manual', 1300, 1450), ('bridges', 1850, 3100)]
    notes = [{'id': key, 'start': 7+i, 'duration': .5, 'velocity': .75, 'midi': 65,
              'origin': 'manual' if key == 'manual' else 'transcribed'} for i, (key, *_) in enumerate(spans)]
    prior = {'version': 'lead-ownership-1', 'partId': 'game-vocals', 'intervals': [
        {'reason': 'listener-rejected', 'startBeat': 7, 'endBeat': 7.5, 'firstBar': 2, 'lastBar': 2, 'noteIds': ['left']}]}
    analysis = {'game': {'inference': {'referenceUsed': False, 'sourceSha256': vocals, 'steps': 8, 'model': 'medium'}},
                'separatorConflictReview': {'version': 'separator-conflict-1', 'status': 'checked', 'windows': 5,
                    'sourceVocalSha256': vocals, 'uploadSha256': upload, 'durationSeconds': 5,
                    'covered': [[.4, 4.5]], 'intervals': [[1, 2], [3, 4]]},
                'leadEventAnchors': {'version': 'lead-event-anchors-1', 'partId': 'game-vocals', 'uploadSha256': upload,
                    'notes': [{'noteId': k, 'midi': 64 if k == 'wrong-pitch' else 65, 'startMs': a, 'endMs': b}
                              for k, a, b in spans]}, 'leadOwnership': prior}
    return {'source': {'kind': 'audio', 'analysis': analysis}, 'originalAudio': {'duration': 5},
            'parts': [{'id': 'game-vocals', 'role': 'lead', 'notes': notes}]}, {'vocal_crosscheck': True, 'uploadSha256': upload}


def test_only_wholly_disputed_recorded_events_are_held_without_changing_the_score_or_listener_verdict():
    project, request = fixture()
    before = deepcopy(project)
    out = attach(project, request)
    intervals = out['source']['analysis']['leadOwnership']['intervals']
    assert intervals[0] == before['source']['analysis']['leadOwnership']['intervals'][0]
    assert intervals[1:] == [
        {'reason': 'separator-disagreement', 'startBeat': 8, 'endBeat': 8.5, 'noteIds': ['inside']},
        {'reason': 'separator-disagreement', 'startBeat': 13, 'endBeat': 13.5, 'noteIds': ['boundary']}]
    assert project == before and out['parts'] is project['parts']
    assert attach(out, request) == out
    del project['source']['analysis']['leadOwnership']
    assert attach(project, request)['source']['analysis']['leadOwnership']['intervals'] == intervals[1:]


@pytest.mark.parametrize('missing', ['not-requested', 'failed', 'unbound', 'foreign-stem', 'wrong-file',
                                     'wrong-duration', 'fallback-clock', 'uncovered', 'duplicate-id', 'other-version', 'no-overlap'])
def test_absent_unbound_or_ambiguous_evidence_does_not_turn_into_new_silence(missing):
    p, req = fixture(); a = p['source']['analysis']; c = a['separatorConflictReview']
    if missing == 'not-requested': req['vocal_crosscheck'] = False
    if missing == 'failed': c['status'] = 'failed'
    if missing == 'unbound': del c['sourceVocalSha256']
    if missing == 'foreign-stem': a['game']['inference']['sourceSha256'] = 'c' * 64
    if missing == 'wrong-file': c['uploadSha256'] = 'c' * 64
    if missing == 'wrong-duration': p['originalAudio']['duration'] = 3
    if missing == 'fallback-clock': del a['leadEventAnchors']
    if missing == 'uncovered': c['covered'] = [[0, 1]]
    if missing == 'duplicate-id': a['leadEventAnchors']['notes'].append(a['leadEventAnchors']['notes'][0])
    if missing == 'other-version': a['leadOwnership']['version'] = 'future'
    if missing == 'no-overlap': c['intervals'] = []
    assert attach(p, req) is p
