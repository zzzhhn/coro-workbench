from copy import deepcopy

import numpy as np
import pytest

from server.vocal_plateau import recover_repeated_attacks


def phrase(directory, case='clear'):
    t = np.arange(100) / 100
    for name in ('game', 'branch-scores', 'backing'):
        d = directory / name
        d.mkdir()
        if case == 'missing' and name == 'backing':
            continue
        midi = np.full_like(t, 66.)
        midi[50:70] = 63.
        if case == 'scoop':
            midi[50:70] = np.linspace(61, 66, 20)
        if case == 'bleed' and name == 'game':
            midi[50:70] = 66.
        if case == 'octave':
            midi[50:70] = 54.
        active = np.full_like(t, float(name != 'backing' or case == 'harmony'))
        if case in ('consonant', 'dropout', 'too_short'):
            midi[50:53] = [65, 64, 63.6]
            midi[62:64] = [62, 61]
            if case == 'dropout':
                active[56:62] = 0
            else:
                active[64 if case == 'consonant' else 61:70] = 0
        if case == 'truncated' and name == 'backing':
            active, midi = active[:60], midi[:60]
        np.savez(d / 'vocals-fcpe.npz', time=t[:len(midi)], activation=active, f0=440*2**((midi-69)/12))
    notes = [dict(id='n'+str(i), midi=66, origin='transcribed', start=i, duration=1) for i in range(2)]
    anchors = [dict(noteId='n1', midi=66, startMs=500, endMs=700)]
    if case == 'manual':
        notes[-1]['origin'] = 'manual'
    if case == 'tie':
        notes[0]['tieTo'] = 'n1'
    if case == 'spoken':
        notes[1]['vocalDelivery'] = 'spoken'
    if case == 'changed':
        anchors[0]['midi'] = 65
    return {'parts': [dict(id='mic', role='lead', notes=notes)], 'source': {'kind': 'audio', 'analysis': {
        'leadEventAnchors': {'partId': 'mic', 'notes': anchors}
    }}}


@pytest.mark.parametrize('case', ['clear', 'consonant'])
def test_anchor_clock_not_quantized_start_and_preserve_provenance(tmp_path, case):
    p = phrase(tmp_path, case)
    before = deepcopy(p)
    changes = []
    new = recover_repeated_attacks(tmp_path, p, changes)
    assert p == before
    assert changes == [dict(noteId='n1', midi=66, newMidi=63, startMs=500, endMs=700)]
    assert new['parts'][0]['notes'][-1] == {**before['parts'][0]['notes'][-1], 'midi': 63}
    assert new['source']['analysis']['leadEventAnchors']['notes'][0]['midi'] == 63
    assert recover_repeated_attacks(tmp_path, new, []) is new


@pytest.mark.parametrize('case', ['missing', 'harmony', 'scoop', 'bleed', 'octave', 'manual', 'tie',
                                  'spoken', 'changed', 'dropout', 'too_short', 'truncated'])
def test_do_not_infer_a_repeated_attack_from_an_ambiguous_pitch(tmp_path, case):
    p = phrase(tmp_path, case)
    changes = []
    assert recover_repeated_attacks(tmp_path, p, changes) is p
    assert changes == []


@pytest.mark.parametrize('case', ['pickup', 'competing', 'unclear', 'manual', 'slur', 'gap'])
def test_short_pickup_before_an_independent_landing(tmp_path, case):
    p = phrase(tmp_path)
    t = np.arange(100) / 100
    for name in ('game', 'branch-scores', 'backing'):
        initial = 66 if name == 'game' and case == 'unclear' else 64
        pitch = np.where(t < .14, initial, 66)
        active = np.full_like(t, float(name != 'backing' or case == 'competing'))
        np.savez(tmp_path / name / 'vocals-fcpe.npz', time=t, activation=active,
                 f0=440*2**((pitch-69)/12))
    notes = p['parts'][0]['notes']
    notes[0]['duration'] = .25
    notes[1]['start'] = .25
    if case == 'manual':
        notes[0]['origin'] = 'manual'
    if case == 'slur':
        notes[0]['slurTo'] = 'n1'
    anchors = p['source']['analysis']['leadEventAnchors']
    anchors['notes'] = [dict(noteId='n0', midi=66, startMs=0, endMs=140),
                        dict(noteId='n1', midi=66, startMs=220 if case == 'gap' else 140, endMs=680)]
    before = deepcopy(p)
    audit = []
    result = recover_repeated_attacks(tmp_path, p, audit)
    assert p == before
    if case == 'pickup':
        assert [n['midi'] for n in result['parts'][0]['notes']] == [64, 66]
        assert [n['midi'] for n in result['source']['analysis']['leadEventAnchors']['notes']] == [64, 66]
        assert len(audit) == 1
        assert recover_repeated_attacks(tmp_path, result, []) is result
    else:
        assert result is p and not audit
