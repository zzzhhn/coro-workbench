from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf

from server.vocal_recovery import refine_attacks


def project(pitches, starts, duration=.5):
    notes = [dict(id=f'n{i}', midi=m, start=t, duration=duration, velocity=.8, origin='transcribed')
             for i, (t, m) in enumerate(zip(starts, pitches))]
    anchors = [dict(noteId=n['id'], midi=n['midi'], startMs=n['start']*500,
                    endMs=(n['start']+duration)*500) for n in notes]
    data = dict(leadEventAnchors=dict(partId='game-vocals', notes=anchors))
    return dict(tempo=120, originalAudio=dict(tempo=120, offsetSeconds=0),
                source=dict(kind='audio', analysis=data),
                parts=[dict(role='lead', id='game-vocals', notes=notes)])


def voices(tmp_path, repeats=(1., .65, .35), lead_repeats=False, different=False):
    rng = np.random.default_rng(19)
    mix = np.zeros(16000)
    voice = np.zeros_like(mix)
    impulse = rng.normal(size=1800) * .08
    for i, gain in enumerate(repeats):
        start = 2000 + 4000*i
        if different:
            impulse = rng.normal(size=1800) * .08
        mix[start:start+len(impulse)] = impulse * gain
        if i == 0 or lead_repeats:
            voice[start:start+len(impulse)] = impulse * gain
    for f, x in [('vocals', mix), ('lead', voice)]:
        sf.write(tmp_path / f'stem-{f}.wav', x, 8000)


def test_optional_arrangement_cue_cannot_protect_an_echo(tmp_path):
    voices(tmp_path)
    p = project([57, 57, 57, 58], [.5, 1.5, 2.5, 3.5])
    cues = [{'anchors': [{'id': key}]} for key in ('n0', 'n2')]
    p['source']['analysis']['independentVocals'] = {'stackedTurns': cues}
    result = refine_attacks(tmp_path, p, [])
    assert [n['id'] for n in result['parts'][0]['notes']] == ['n0', 'n3']
    assert result['source']['analysis']['independentVocals']['stackedTurns'] == cues[:1]
    assert len(cues) == 2


def test_rejects_only_the_quiet_echo_train(tmp_path):
    voices(tmp_path)
    p = project([57, 57, 57, 58], [.5, 1.5, 2.5, 3.5])
    original = deepcopy(p)
    audit = []
    result = refine_attacks(tmp_path, p, audit)
    assert [n['id'] for n in result['parts'][0]['notes']] == ['n0', 'n3']
    assert [a['noteId'] for a in result['source']['analysis']['leadEventAnchors']['notes']] == ['n0', 'n3']
    assert all(v['seed'] == 'n0' for v in audit) and len(audit) == 2
    assert p == original
    assert refine_attacks(tmp_path, result, []) is result


@pytest.mark.parametrize('case', ['manual', 'single', 'repeated', 'level', 'words', 'different',
                                   'tied', 'relay', 'missing', 'spoken', 'arranged'])
def test_keep_ambiguous_or_owned_attacks(tmp_path, case):
    voices(tmp_path, repeats=(1., 1., 1.) if case=='level' else (1., .6, .3),
           lead_repeats=case=='repeated', different=case=='different')
    p = project([62, 62, 62], [.5, 1.5, 2.5])
    n = p['parts'][0]['notes'][-1]
    a = p['source']['analysis']
    if case == 'manual':
        n['origin'] = 'manual'
    if case == 'single':
        p['parts'][0]['notes'].pop()
    if case == 'words':
        a['sungWords'] = dict(words=[dict(noteId='n2', text='ha')])
    if case == 'tied':
        p['parts'][0]['notes'][1]['tieTo'] = 'n2'
    if case == 'relay':
        a['independentVocals'] = dict(layers=[dict(linkedNotes=['n2'])])
    if case == 'missing':
        (tmp_path/'stem-lead.wav').unlink()
    if case == 'spoken':
        n['vocalDelivery'] = 'spoken'
    if case == 'arranged':
        p['arrangement'] = {'options': {}}
    changes = []
    assert refine_attacks(tmp_path, p, changes) is p
    assert not changes


def contours(folder, second=65, split=.375):
    t = np.arange(120)/100
    for name, target in [('game', 65), ('branch-scores', second)]:
        root = folder / name
        root.mkdir()
        p = np.where(t < .25, 60, np.where(t < split, target, 67))
        np.savez(root / 'vocals-fcpe.npz', time=t, f0=440*2.**((p-69)/12), activation=t*0+1)


def test_recover_step_with_one_syllable_and_unmodified_end(tmp_path):
    contours(tmp_path)
    p = project([60, 67, 65], [0, .5, 1])
    a = p['source']['analysis']
    a['sungWords'] = dict(words=[dict(noteId='n1', midi=67, start=.5, duration=.5, text='hi')])
    a['leadOnsetPreview'] = dict(gestures=[dict(noteId='n1')])
    copy = deepcopy(p)
    log = []
    updated = refine_attacks(tmp_path, p, log)
    assert copy == p
    lead = updated['parts'][0]['notes']
    assert [(v['midi'], v['start'], v['duration']) for v in lead] == [
        (60, 0, .5), (65, .5, .25), (67, .75, .25), (65, 1, .5)]
    assert lead[1]['slurTo'] == lead[2]['id']
    a = updated['source']['analysis']
    assert a['sungWords']['words'] == [dict(noteId='n1', midi=65, start=.5, duration=.25, text='hi')]
    assert not a.get('leadOnsetPreview')
    timing = a['leadEventAnchors']['notes']
    assert timing[2]['vowelFrom'] == timing[1]['noteId'] == 'n1'
    assert timing[2]['startMs'] == timing[1]['endMs'] == log[0]['pivotMs']
    assert refine_attacks(tmp_path, updated, []) is updated


@pytest.mark.parametrize('case', ['glide','conflict','no_return','rest','tied','unison','too_fast'])
def test_steps_abstain(tmp_path, case):
    contours(tmp_path, second=64 if case=='conflict' else 65, split=.30 if case=='glide' else .375)
    p = project([65 if case=='unison' else 60, 67, 64 if case=='no_return' else 65],
                [0, .5, 2 if case=='rest' else 1])
    if case == 'tied':
        p['parts'][0]['notes'][0]['slurTo'] = 'n1'
    if case == 'too_fast':
        p['tempo'] = p['originalAudio']['tempo'] = 175
    assert refine_attacks(tmp_path, p, []) is p


@pytest.mark.parametrize('variant', ['clean', 'another_voice', 'turn_back', 'short', 'no_track', 'manual'])
def test_separate_syllable_after_breath_needs_two_plateaus_and_continuation(tmp_path, variant):
    p = project([60, 64, 62 if variant == 'turn_back' else 66], [0, 2, 2.5])
    p['tempo'] = p['originalAudio']['tempo'] = 75
    if variant == 'manual':
        p['parts'][0]['notes'][1]['origin'] = 'manual'
    a = p['source']['analysis']
    for n in a['leadEventAnchors']['notes']:
        n.update(startMs=n['startMs']*1.6, endMs=n['endMs']*1.6)
    a['sungWords'] = {'words': [dict(noteId='n1', text='ma', midi=64, start=2, duration=.5)]}
    t = np.arange(300)/100
    pitch = np.where(t < (1.71 if variant == 'short' else 1.79), 62, 64)
    for name in ('game', 'branch-scores', 'backing'):
        if variant == 'no_track' and name == 'backing':
            continue
        root = tmp_path / name
        root.mkdir()
        active = np.full_like(t, float(name != 'backing' or variant == 'another_voice'))
        np.savez(root/'vocals-fcpe.npz', time=t, activation=active, f0=440*2**((pitch-69)/12))
    before = deepcopy(p)
    audit = []
    result = refine_attacks(tmp_path, p, audit)
    assert p == before
    if variant != 'clean':
        assert result is p and not audit
        return
    assert [n['midi'] for n in result['parts'][0]['notes']] == [60, 62, 64, 66]
    assert result['source']['analysis']['sungWords']['words'][0]['duration'] == .25
    assert audit[0]['kind'] == 'pickup'
    assert refine_attacks(tmp_path, result, []) is result


def turn_tracks(tmp_path, changes, case):
    t = np.arange(220) / 100
    pitch = np.zeros_like(t)
    for start, midi in changes:
        pitch[t >= start] = midi
    for name in ('game', 'branch-scores', 'backing'):
        if case == 'missing' and name == 'backing':
            continue
        root = tmp_path / name
        root.mkdir()
        active = np.full_like(t, float(name != 'backing' or case == 'backing'))
        line = pitch + (1 if name == 'branch-scores' and case == 'conflict' else 0)
        np.savez(root / 'vocals-fcpe.npz', time=t, activation=active, f0=440*2**((line-69)/12))


@pytest.mark.parametrize('case', ['clean', 'conflict', 'backing', 'missing', 'manual', 'gap'])
def test_held_vowel_after_leap_keeps_word_and_release(tmp_path, case):
    p = project([60, 67, 65], [0, 1, 2], duration=1)
    analysis = p['source']['analysis']
    analysis['sungWords'] = dict(words=[dict(noteId='n1', text='ma', midi=67, start=1, duration=1)])
    if case == 'manual':
        p['parts'][0]['notes'][1]['origin'] = 'manual'
    if case == 'gap':
        analysis['leadEventAnchors']['notes'][2]['startMs'] += 90
    turn_tracks(tmp_path, [(0, 60), (.5, 65), (.70, 67), (1, 65)], case)
    audit = []
    result = refine_attacks(tmp_path, p, audit)
    if case != 'clean':
        assert result is p and not audit
        return
    lead = result['parts'][0]['notes']
    assert [n['midi'] for n in lead] == [60, 65, 67, 65]
    assert lead[1]['slurTo'] == lead[2]['id']
    assert lead[2]['start'] + lead[2]['duration'] == 2
    assert len(result['source']['analysis']['sungWords']['words']) == 1
    assert audit[0]['kind'] == 'leap'
    assert refine_attacks(tmp_path, result, []) is result


@pytest.mark.parametrize('case', ['clean', 'single', 'locked', 'tied', 'backing', 'conflict', 'missing', 'authored'])
def test_repeated_passing_tones_borrow_from_previous_only(tmp_path, case):
    p = project([67, 64, 67, 64], [0, .5, 1, 1.5])
    lead = p['parts'][0]['notes']
    if case == 'locked':
        lead[0]['locked'] = True
    if case == 'tied':
        lead[0]['tieTo'] = 'n1'
    if case == 'authored':
        lead[1]['graceBefore'] = [dict(midi=62)]
    turn_tracks(tmp_path, [(0, 67), (.16, 66), (.25, 64), (.5, 67),
                           (.66, 67 if case == 'single' else 66), (.75, 64)], case)
    before = deepcopy(p)
    audit = []
    result = refine_attacks(tmp_path, p, audit)
    assert before == p
    if case != 'clean':
        assert result is p and not audit
        return
    notes = result['parts'][0]['notes']
    assert [n['start'] for n in notes] == [0, .5, 1, 1.5]
    assert [n['duration'] for n in notes] == [.5] * 4
    assert [a['kind'] for a in audit] == ['passing', 'passing']
    for n in (notes[1], notes[3]):
        grace, = n['graceBefore']
        assert grace['midi'] == 66 and 0 < grace['stealPrevious'] < 50
    assert refine_attacks(tmp_path, result, []) is result


@pytest.mark.parametrize('case', ['clean', 'vibrato', 'conflict', 'backing'])
def test_neighbor_and_return_requires_one_uninterrupted_turn(tmp_path, case):
    p = project([65, 64, 62], [0, 1, 2], duration=1)
    changes = [(0, 65), (.5, 64), (.80, 65), (.88, 64), (1, 62)]
    if case == 'vibrato':
        changes[2:2] = [(.62, 65), (.68, 64)]
    turn_tracks(tmp_path, changes, case)
    result = refine_attacks(tmp_path, p, [])
    if case != 'clean':
        assert result is p
        return
    grace = result['parts'][0]['notes'][2]['graceBefore']
    assert [g['midi'] for g in grace] == [65, 64]
    assert 0 < sum(g['stealPrevious'] for g in grace) <= 50
    assert refine_attacks(tmp_path, result, []) is result


@pytest.mark.parametrize('block', ['other-track', 'word', 'breath', 'clock', 'none'])
def test_clipped_last_vowel_needs_an_anchor_and_a_real_sustain(tmp_path, block):
    p = project([67, 63, 62], [0, .5, 2])
    notes = p['parts'][0]['notes']
    notes[1]['duration'] = .125
    analysis = p['source']['analysis']
    analysis['leadEventAnchors']['notes'][1]['endMs'] = 485
    if block == 'word':
        analysis['sungWords'] = {'words': [{'noteId': 'n1'}]}
    if block == 'breath':
        notes[2]['start'] = 1.125
    if block == 'clock':
        analysis['leadEventAnchors']['notes'][1]['startMs'] = 80
    t = np.arange(150)/100
    for name in ('game', 'branch-scores'):
        path = tmp_path/name
        path.mkdir()
        pitch = 60 if block == 'other-track' and name != 'game' else 63
        line = np.where((t >= .25) & (t <= .48), pitch, 67)
        np.savez(path/'vocals-fcpe.npz', time=t, activation=t*0+1, f0=440*2.**((line-69)/12))
    log = []
    updated = refine_attacks(tmp_path, p, log)
    assert notes[1]['duration'] == .125
    assert updated['parts'][0]['notes'][1]['duration'] == (.5 if block == 'none' else .125)
    assert len(log) == int(block == 'none')
