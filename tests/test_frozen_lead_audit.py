import hashlib
import json

import pytest

from scripts.frozen_lead_audit import evaluate, recording_stages
from scripts.lead_stage_audit import compare


def note(key, at, pitch, **kwargs):
    return dict(id=key, start=at, end=at+.1, midi=pitch, **kwargs)


def test_pitch_order_and_inclusive_boundary():
    ref = [note('a', 1, 61), note('b', 1.1, 63)]
    take = [note('x', 1, 63), note('y', 1.1, 61)]
    assert compare(ref, take, ordered=True)['hits'] == 1
    with pytest.raises(ValueError):
        compare(ref, take[::-1], ordered=True)
    assert compare(ref, [note('x', 1.1612554, 61)], .1612553, ordered=True)['hits'] == 1
    assert compare(ref, [note('x', 1.16126, 61)], .1612553, ordered=True)['hits'] == 0
    assert compare(ref, [note('x', .91, 61), note('y', 1.01, 61)], ordered=True)['pairs'] == [(0, 1)]


def test_reference_digest_audio_and_uncertainty_are_binding():
    events = [note('1', 1, 60, role='lead'), note('2', 2, 62, role='lead', review=True),
              note('3', 3, 62, role='delay'), note('4', 3.5, 65, role='response')]
    ref = dict(audioSha256='1'*64, schema=1, purpose='evaluation-only', windows=[[0, 4]],
               tolerance=.125, status='provisional', events=events)
    payload = json.dumps(ref).encode()
    digest = hashlib.sha256(payload).hexdigest()
    candidates = dict(audioSha256=ref['audioSha256'], stages={'raw': [
        note('a', 1.11, 60), note('b', 2, 74), note('c', 3, 62), note('d', 4, 63)]})
    score = evaluate(payload, digest, candidates)['stages']['raw']
    assert score['hits'] == 1 and score['f1'] == .4 and score['f1At50ms'] == 0
    assert score['pending'] == dict(count=1, hits=0)
    assert score['missedIds'] == ['2'] and score['extraIds'] == ['b', 'c']
    assert score['octavePairs'] == [(1, 1)] and score['outside'] == 1
    with pytest.raises(ValueError, match='freeze'):
        evaluate(payload+b' ', digest, candidates)
    with pytest.raises(ValueError, match='recording'):
        evaluate(payload, digest, dict(candidates, audioSha256='2'*64))


def test_coro_documents_share_upload_clock_across_cut_and_coda():
    def event(key, at, **attrs):
        return dict(id=key, start=at, duration=1, midi=60, **attrs)
    info = dict(kind='audio', pipeline=dict(jobId='job'),
                analysis=dict(leadEventAnchors=dict(uploadSha256='1'*64)))
    source = dict(source=info, id='job', originalAudio=dict(offsetSeconds=-.2, tempo=120),
                  tempo=120, timeSignature=[6, 8], measures=4, parts=[dict(role='lead', notes=[
                      event('note', 3, tieTo='hold'), event('hold', 4), event('speech', 6, vocalDelivery='spoken')])])
    take = dict(source, arrangement=dict(measureMap=[2, 3, 4, None]), parts=[
        dict(role='lead', notes=[event('note', 0), event('answer', 3, vocalTask='lead-response')])])
    result = recording_stages(source, take)
    assert result['stages']['draft'] == [dict(id='note', start=1.3, end=2.3, midi=60)]
    assert result['stages']['solo'] == [dict(id='note', start=1.3, end=1.8, midi=60)]
    with pytest.raises(ValueError, match='untransposed'):
        recording_stages(source, dict(take, source=dict(info, pipeline=dict(jobId='alien'))))
    with pytest.raises(ValueError, match='clock'):
        recording_stages(source, dict(take, parts=[dict(role='lead', notes=[event('new', 9)])]))
    with pytest.raises(ValueError, match='separate melody lanes'):
        recording_stages(source, dict(take, parts=take['parts'] + [dict(role='lead', notes=[event('b', .5)])]))
