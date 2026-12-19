"""Counterexamples are made from independent tones, not a reference arrangement."""
from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest

from server.backing_spectrum import BASE, TOP, FPS
from server.vocal_layers import decode


def line(label, start, duration, pitch, **extra):
    return dict(id=label, midi=pitch, start=start, duration=duration, velocity=.7, origin='transcribed',
                sourceStartMs=round(500 * start), sourceEndMs=round(500 * (start + duration)), **extra)


def example(melody, backing, *, reverse=False, frames=120):
    """Each hypothesis has real f0 times, GAME attacks and a separate spectral witness."""
    signals = {key: np.zeros((frames, TOP - BASE + 1)) for key in ('original', 'vocals', 'lead', 'backing')}
    contours = {}
    for key, notes in (('lead', melody), ('backing', backing)):
        pitch = np.full(frames, np.nan)
        for note in notes:
            sl = slice(round(FPS*note['start']/2), round(FPS*(note['start']+note['duration'])/2))
            midi = note['midi']
            pitch[sl] = midi
            for k in ('vocals', 'original', key):
                signals[k][sl, midi-BASE] += 12
        contours[key] = pitch
    if reverse:
        for bank in (signals, contours):
            bank['lead'], bank['backing'] = bank['backing'], bank['lead']
    pair = dict(lead=backing if reverse else melody, backing=melody if reverse else backing)
    project = dict(timeSignature=[4, 4], measures=3, tempo=120, source={'analysis': {
        'rhythm': {'bpm': 120, 'offsetSeconds': 0}}},
        parts=[{'role': 'lead', 'id': 'game-vocals', 'notes': melody},
               {'role': 'harmony', 'id': 'harmony-backing', 'notes': pair['backing']}])
    return project, pair, signals, contours


@pytest.mark.parametrize('reverse', [False, True])
def test_independent_release_across_notes_and_branch_swap(reverse):
    args = example([line('a', 0, 1, 60), line('b', 1, 1, 62), line('c', 2, 1, 64)],
                   [line('x', .5, 1.5, 67), line('y', 2, 1, 69)], reverse=reverse)
    original = deepcopy(args[0])
    data = decode(*args)
    assert args[0] == original
    phrase, = data['phrases']
    assert phrase['kind'] == 'duet'
    assert phrase['branch'] == ('lead' if reverse else 'backing')
    assert [n['id'] for n in phrase['anchors']] == ['a', 'b', 'c']
    assert [(n['id'], n['start'], n['duration']) for n in phrase['notes']] == [('x', .5, 1.5), ('y', 2, 1)]
    assert all(n['pairedFrames'] >= 8 for n in phrase['notes'])


@pytest.mark.parametrize('problem', ['unison', 'harmonic', 'no-f0', 'no-vocal', 'no-original',
                                     'instrument', 'delayed-copy', 'too-short', 'uncorroborated-solo'])
def test_no_duet_from_a_single_singer_or_an_unwitnessed_layer(problem):
    melody = [line('a', 0, 1, 60), line('b', 1, 1, 62)]
    other = [line('x', 0, 1, 67), line('y', 1, 1, 69)]
    if problem in ('unison', 'harmonic', 'delayed-copy'):
        offset = .25 if problem == 'delayed-copy' else 0
        other = [line(n['id']+'copy', n['start']+offset, 1, n['midi']+(12 if problem == 'harmonic' else 0))
                 for n in melody]
    if problem == 'too-short':
        other = [line('x', .5, .095, 67)]
    p, pair, spectra, contours = example(melody, other)
    if problem == 'no-f0':
        contours['backing'][:] = np.nan
    if problem == 'no-vocal':
        spectra['vocals'][:, 67-BASE:] = 0
    if problem == 'no-original':
        spectra['original'][:, 67-BASE:] = 0
    if problem == 'instrument':
        spectra['instrument'] = spectra['backing'] * 10
    if problem == 'uncorroborated-solo':
        contours['lead'][:] = np.nan
        spectra['vocals'][:, :65-BASE] = 0
    assert decode(p, pair, spectra, contours)['phrases'] == []


def test_single_octave_needs_a_distinct_attack_and_register_evidence():
    melody = [line('a', 0, 3, 60)]
    args = example(melody, [line('upper', 1, 1, 72)])
    assert decode(*args)['phrases'][0]['kind'] == 'duet'
    # A strong harmonic in both branches with no independent separation.
    args[2]['lead'][:, 72-BASE] = 12
    args[2]['backing'][:, 60-BASE] = 12
    assert not decode(*args)['phrases']


def interrupted(primary=69, *, printed='adlib', **changes):
    """Two overlapping jobs. The moving answer wins the mono transcription.
    The lead branch can only hear the hold clearly once the answer stops."""
    from server.vocal_registers import _regions, reconcile
    support = 126-primary
    fg = ([line('other', 0, 6, support)] if printed == 'pad' else
          [line('move', 1, .5, 62), line('turn', 1.5, 1, 64)])
    fg[0].update(changes)
    backing = [line('b', 0, 6, support)]
    p, pair, tracks, contour = example(fg, backing)
    frames = np.zeros((90, 18, 6), bool)
    frames[10:62, 17] = True
    frames[10:62, 17, 4] = primary == 69
    clock = [dict(noteId=n['id'], sourceStartSeconds=n['sourceStartMs']/1000,
                  sourceEndSeconds=n['sourceEndMs']/1000) for n in fg]
    tune, registers = reconcile(fg, clock, p['source']['analysis']['rhythm'], _regions(frames), backing)
    assert tune == fg and not registers['pairs']
    for name in ('original', 'vocals', 'lead'):
        tracks[name][12:64, primary-BASE] = 8.
    contour['lead'][42:64] = primary
    return p, pair, tracks, contour, registers


@pytest.mark.parametrize('primary', [57, 69])
def test_a_held_melody_can_cross_an_independently_moving_answer(primary):
    p, pair, tracks, contours, report = interrupted(primary)
    before = deepcopy(p)
    result = decode(p, pair, tracks, contours, registers=report)
    layer, = [r for r in result['phrases'] if r['branch'] == 'stereo']
    assert layer['kind'] == 'duet' and layer['register']['main'] == primary
    assert layer['register']['guideId'] == 'b'
    assert [n['id'] for n in layer['anchors']] == ['move', 'turn']
    n, = layer['notes']
    assert n['midi'] == primary and n['id'] != 'b'
    assert .75 <= n['start'] <= 1.25 and 4.75 <= n['start']+n['duration'] <= 5.25
    assert n['sourceStartMs'] >= 400 and n['sourceEndMs'] <= 2600
    assert p == before


@pytest.mark.parametrize('change', ['manual', 'spoken', 'words', 'same', 'moved', 'silent',
                                    'weak', 'wrong', 'late', 'clock', 'no-pad'])
def test_no_held_melody_from_just_a_lower_guide_or_stale_decision(change):
    overrides = dict(manual={'origin':'manual'}, spoken={'vocalDelivery':'spoken'}, words={'lyric':'ba'})
    p, pair, tracks, contours, report = interrupted(**overrides.get(change, {}))
    if change == 'same':
        p['parts'][0]['notes'][0]['midi'] = 69
    if change == 'moved':
        p['parts'][1]['notes'][0]['start'] += 2
    if change == 'silent':
        tracks['original'][:] = 0
    if change == 'weak':
        contours['lead'][43:] = np.nan
    if change == 'wrong':
        contours['lead'][:] = 57
    if change == 'no-pad':
        contours['backing'][:] = np.nan
    if change == 'late':
        contours['backing'][41:65] = np.nan
    if change == 'clock':
        pair['backing'][0]['sourceEndMs'] = 400
    data = decode(p, pair, tracks, contours, registers=report)
    assert not any(l['branch'] == 'stereo' for l in data['phrases'])


def test_harmony_colouring_is_not_automatically_a_solo():
    args = example([line('a', 0, 1, 60), line('b', 1, 1, 62)],
                   [line('x', 0, 1, 64), line('y', 1, 1, 65)])
    assert decode(*args)['phrases'][0]['kind'] == 'harmony'


def test_response_needs_a_phrase_and_does_not_extend_the_foreground():
    args = example([line('a', 0, 1, 60), line('b', 4, 1, 62)],
                   [line('x', 1.5, .5, 67), line('y', 2, .75, 65)])
    data = decode(*args)
    assert [p['kind'] for p in data['phrases']] == ['response']
    assert data['phrases'][0]['anchors'] == []
    args = example(args[0]['parts'][0]['notes'], [line('x', 1.5, 1, 67)])
    assert not decode(*args)['phrases']


def test_failure_of_optional_layers_does_not_erase_the_existing_sung_cues(tmp_path, monkeypatch):
    from server import backing_harmony, backing_phrases, vocal_layers
    from server.storage import Cancelled
    args = example([line('a', 0, 1, 60)], [])
    p = args[0]
    p['source']['analysis']['quality'] = {'arrangementDraftVersion': 'recording-arrangement-draft-1'}
    for name in ('original', 'stem-lead'):
        (tmp_path / (name+'.wav')).touch()
    status = SimpleNamespace(check_cancelled=lambda: None, update=lambda *args: None)
    monkeypatch.setattr(backing_phrases, 'read_tracks', lambda **kw: args[2])
    monkeypatch.setattr(backing_phrases, 'decode', lambda *a: {'phrases': [{'notes': []}]})
    audit = {}
    updated = backing_harmony.attach_phrases(tmp_path, p, audit, status)
    assert updated['source']['analysis']['backingPhrases']['phrases']
    assert audit['independentVocals']['status'] == 'unavailable'
    def cancelled(*a, **kw):
        raise Cancelled()
    monkeypatch.setattr(vocal_layers, 'analyze', cancelled)
    with pytest.raises(Cancelled):
        backing_harmony.attach_phrases(tmp_path, p, {}, status)


def test_stereo_register_reuses_only_the_heard_portion_of_the_pad():
    from server.vocal_registers import VERSION, reconcile
    main = line('hook', 0, 4, 60)
    pad = line('pad', 0, 6, 60)
    p, pair, signals, contours = example([main], [pad], frames=240)
    region = dict(start=.35, end=1.96, main=72, support=60, pairedFrames=27, supportFrames=30,
                  centre=list(range(48)), distinctFrames=12)
    melody, registers = reconcile([main], [{'noteId': 'hook', 'sourceStartSeconds': 0,
                                           'sourceEndSeconds': 2}], dict(bpm=120, offsetSeconds=0),
                                  [region], [pad])
    p['parts'][0]['notes'] = melody
    assert registers['version'] == VERSION and melody[0]['midi'] == 72
    data = decode(p, pair, signals, contours, registers=registers)
    layer, = data['phrases']
    assert layer['register'] == {'main': 72, 'distinctFrames': 12}
    note, = layer['notes']
    assert (note['id'], note['midi'], note['start'], note['duration']) == ('pad', 60, .75, 3.25)
    assert layer['backingAnchors'][0]['duration'] == 6
    assert layer['anchors'][0]['midi'] == 72
    melody[0]['midi'] = 62
    assert all('register' not in l for l in decode(p, pair, signals, contours, registers=registers)['phrases'])


def test_signed_branch_job_and_pitch_clock_reach_arrangement_draft(tmp_path, monkeypatch):
    from server import backing_harmony, backing_phrases
    from server.branch_score_review import VERSION
    from server.storage import atomic_json
    from server.vocal_layers import analyze

    p, pair, signals, contours = example([line('a', 0, 2, 60)], [line('x', .5, 1, 67)])
    p['source']['analysis']['quality'] = {'arrangementDraftVersion': 'recording-arrangement-draft-1',
                                          'foregroundStatus': 'measured'}
    for side, name in [('lead', 'branch-scores'), ('backing', 'backing')]:
        d = tmp_path/name
        d.mkdir()
        pitch = np.repeat(contours[side], 4)
        np.savez(d/'vocals-fcpe.npz', time=np.arange(len(pitch))*.01,
                 f0=np.nan_to_num(440*2**((pitch-69)/12)), activation=np.ones_like(pitch))
    header = dict(version=VERSION, status='ready', bpm=120, offsetSeconds=0, timeSignature=[4, 4],
                  steps=8, uploadSha256='f'*64)
    atomic_json(tmp_path/'branch-scores/result.json', {**pair, **header})
    atomic_json(tmp_path/'request.json', {'uploadSha256': 'f'*64})
    for name in ('original', 'stem-lead'):
        (tmp_path/(name+'.wav')).touch()
    status = SimpleNamespace(check_cancelled=lambda: None, update=lambda *args: None)
    monkeypatch.setattr(backing_phrases, 'read_tracks', lambda **kw: signals)
    monkeypatch.setattr(backing_phrases, 'decode', lambda *a: None)
    p['source']['analysis']['backingHarmony'] = {'status': 'complete'}
    p['source']['analysis']['transforms'] = []
    result = backing_harmony.finish_phrases(tmp_path, p, status)
    a = result['source']['analysis']
    assert a['independentVocals']['phrases'][0]['notes'][0]['id'] == 'x'
    assert a['backingHarmony']['independentVocals']['notes'] == 1
    assert a['quality']['independentVocalStatus'] == 'measured'
    assert result['parts'] == p['parts']
    assert 'independentVocals' not in p['source']['analysis']
    for key, invalid in [('bpm', 125), ('uploadSha256', 'e'*64), ('steps', 2)]:
        atomic_json(tmp_path/'branch-scores/result.json', {**pair, **header, key: invalid})
        with pytest.raises(ValueError):
            analyze(tmp_path, p, signals, lambda: None)
    retry = backing_harmony.finish_phrases(tmp_path, result, status)['source']['analysis']
    assert retry['quality']['independentVocalStatus'] == 'unavailable'
    assert 'independentVocals' not in retry


def test_spoken_timing_can_carry_a_sung_partner_without_turning_speech_into_pitch():
    spoken = line('a', 0, 1, 67, vocalDelivery='spoken')
    p, pair, signals, contours = example([spoken], [line('x', .25, .75, 62)])
    # Retained MIDI 67 is just an editing fallback for the spoken attack.
    contours['lead'][:] = np.nan
    phrase, = decode(p, pair, signals, contours)['phrases']
    assert phrase['kind'] == 'duet'
    assert phrase['anchors'][0]['vocalDelivery'] == 'spoken'
    assert phrase['notes'][0]['midi'] == 62
    pair['backing'][0]['vocalDelivery'] = 'spoken'
    assert decode(p, pair, signals, contours)['phrases'] == []
