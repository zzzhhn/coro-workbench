from copy import deepcopy

import pytest

from server.vocal_pair_review import pair_review


def fixture():
    vocal, upload = 'c' * 64, 'd' * 64
    model = {'model': 'medium', 'steps': 8, 'thresholds': [.2, .2], 'referenceUsed': False,
             'sourceSha256': vocal, 'sourceAudio': '/recording/stem-vocals.wav'}
    raw = {**model, 'events': [{'midi': 56, 'start': 1.11, 'end': 1.22, 'segment': 0},
                              {'midi': 58, 'start': 1.22, 'end': 1.50, 'segment': 0}]}
    ids = ['game-0', 'game-1']; key = '~'.join(ids)
    action = {'action': 'unworded-onset-approach', 'sourceIds': ids, 'sourcePitches': [56, 58],
              'scorePitch': 58, 'startSeconds': 1.11, 'endSeconds': 1.5}
    details = {'version': 'test-notation', 'perception': [action], 'timing': [{'noteId': key, 'sourceIds': ids,
               'sourceStartSeconds': 1.11, 'sourceEndSeconds': 1.5, 'fallback': False}]}
    analysis = {'game': {'inference': model, 'notationVersion': details['version']},
                'leadEventAnchors': {'version': 'lead-event-anchors-1', 'partId': 'game-vocals', 'uploadSha256': upload,
                                     'notes': [{'noteId': key, 'midi': 58, 'startMs': 1110, 'endMs': 1500}]}}
    project = {'source': {'kind': 'audio', 'analysis': analysis}, 'originalAudio': {'duration': 5},
               'parts': [{'id':'game-vocals','role':'lead','notes':[{'id':key,'midi':58,'start':4,'duration':.75,'origin':'transcribed'}]}]}
    return project, raw, details, upload, vocal


def test_no_pitch_pair_on_a_spoken_event():
    project, raw, details, upload, vocal = fixture()
    project['parts'][0]['notes'][0]['vocalDelivery'] = 'spoken'
    assert pair_review(project, raw, details, upload, vocal) is None


def test_shows_two_original_attacks_on_their_recording_clock_without_changing_the_score():
    p, raw, details, upload, vocal = fixture(); before = deepcopy(p)
    value = pair_review(p, raw, details, upload, vocal)
    assert value['uploadSha256'] == upload and value['sourceVocalSha256'] == vocal
    assert value['pairs'] == [{'noteId':'game-0~game-1','midi':58,'startBeat':4,'durationBeats':.75,
                              'raw':[{'id':'game-0','midi':56,'startMs':1110,'endMs':1220},
                                     {'id':'game-1','midi':58,'startMs':1220,'endMs':1500}]}]
    assert p == before


@pytest.mark.parametrize('case', ['wrong-stem','wrong-upload','different-window','not-the-written-version',
                                'fallback','old-id-on-a-new-pitch','copied-id','other-action','non-adjacent','moved-clock'])
def test_never_synthesizes_a_missing_pair_from_a_note_name_or_from_another_stem(case):
    p, raw, details, upload, vocal = fixture(); row = details['perception'][0]
    if case == 'wrong-stem': vocal = '1' * 64
    if case == 'wrong-upload': upload = '1' * 64
    if case == 'different-window': raw['events'][0]['segment'] = 2
    if case == 'not-the-written-version': details['version'] = 'other'
    if case == 'fallback': details['timing'][0]['fallback'] = True
    if case == 'old-id-on-a-new-pitch': raw['events'][0]['midi'] = 64
    if case == 'copied-id': details['timing'].append(dict(details['timing'][0], noteId='duplicate-owner'))
    if case == 'other-action': row['action'] = 'same-attack-in-adjacent-windows'
    if case == 'non-adjacent': raw['events'].insert(1,dict(raw['events'][0]))
    if case == 'moved-clock': p['source']['analysis']['leadEventAnchors']['notes'][0]['endMs'] += 1
    assert pair_review(p, raw, details, upload, vocal) is None
