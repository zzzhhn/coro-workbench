"""Synthetic choirs on a recording with a cut and a silent pickup."""
from copy import deepcopy

import pytest

from scripts.arrangement_similarity import compare


MAP = [[0, 4, 0, 2], [4, 8, 4, 6]]


def voice(role, midi, starts, **kw):
    return dict(role=role, notes=[dict(id=str(i), start=t, duration=1.5, midi=midi, **kw)
                                   for i, t in enumerate(starts)])


def choir():
    notes = [0, 2, 4, 6]
    ref = dict(timeSignature=[4, 4], measures=2, parts=[voice('lead', 60, notes),
               voice('harmony', 64, notes), voice('bass', 43, notes)])
    pred = deepcopy(ref)
    pred.update(originalAudio=dict(duration=6, offsetSeconds=-2, tempo=120), tempo=120,
                arrangement=dict(measureMap=[2, 4], options={}))
    return ref, pred


def test_edition_cut_unison_and_an_octave_are_not_an_exact_transcription():
    ref, pred = choir()
    pred['parts'][0]['notes'][0]['midi'] += 12
    pred['parts'].append(voice('lead', 66, [1], vocalTask='countervoice'))
    pred['parts'].append(voice('harmony', 76, [0, 2, 4, 6]))
    pred['parts'].append(voice('percussion', 36, [0, 2, 4, 6]))
    result = compare(ref, pred, MAP)
    assert result['score'] == 1
    assert result['detail']['lead']['onset']['f1'] == .75
    assert result['detail']['harmony']['onset']['predicted'] == 8
    assert result['vp']['predicted'] == 4 and result['pulse'] == 'bass'


def test_adding_pitches_or_omitting_a_bar_cannot_increase_the_score():
    ref, pred = choir()
    pred['parts'].append(voice('harmony', 65, [0, 2, 4, 6]))
    r = compare(ref, pred, MAP)
    assert r['layers']['harmony']['f1'] == .8
    pred['arrangement']['measureMap'][1] = 3  # cut the wrong bar
    missing = compare(ref, pred, MAP)
    assert missing['layers']['melody']['recall'] == .5
    assert missing['score'] < r['score']
    with pytest.raises(ValueError):
        compare(ref, pred, MAP[::-1])


def test_only_a_tempo_mark_outside_the_scored_tail_is_harmless():
    ref, pred = choir()
    ref['parts'][0]['symbols'] = [dict(beat=4, tool='tempo-rit')]
    assert compare(ref, pred, MAP[:1])['passed']
    with pytest.raises(ValueError):
        compare(ref, pred, MAP)


def test_tolerance_does_not_double_spend_an_attack_or_allow_a_kit_swap():
    ref, pred = choir()
    ref['parts'].append(voice('percussion', 36, [0, 2, 4, 6]))
    pred['parts'].append(voice('percussion', 38, [0, 2, 4, 6]))
    pred['parts'][0] = voice('lead', 60, [0.25, 2.26, 4.25, 6.25])
    pred['parts'].append(voice('lead', 60, [0.125]))
    result = compare(ref, pred, MAP)
    assert result['layers']['melody']['matched'] == 3
    assert result['layers']['melody']['predicted'] == 5
    assert result['layers']['rhythm']['f1'] == pytest.approx(1/3)
    assert result['pulse'] == 'kit'
    assert result['detail']['lead']['onset']['matched'] == 0
