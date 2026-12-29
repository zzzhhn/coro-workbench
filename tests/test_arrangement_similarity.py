"""Synthetic choirs on a recording with a cut and a silent pickup."""
from copy import deepcopy
import hashlib
import json
import sys

import pytest

from scripts.arrangement_similarity import compare, evaluation_copy, main, meets_target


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


def test_detached_clock_is_for_assessment_only_and_uses_the_frozen_job():
    ref, pred = choir()
    source = dict(id='job', timeSignature=[4, 4], tempo=120, measures=4,
                  originalAudio=pred.pop('originalAudio'), source=dict(kind='audio', pipeline=dict(jobId='job')))
    pred['source'] = deepcopy(source['source'])
    before = deepcopy(pred)
    prepared = evaluation_copy(pred, source)
    assert compare(ref, prepared, MAP) == compare(ref, choir()[1], MAP)
    assert pred == before and 'originalAudio' not in pred
    for bad in [dict(id='other'), dict(measures=3), dict(tempo=100), dict(timeSignature=[3, 4]),
                dict(originalAudio={**source['originalAudio'], 'alignedThroughBar': 3}),
                dict(source=dict(kind='audio', pipeline=dict(jobId='other')))]:
        with pytest.raises(ValueError):
            evaluation_copy(pred, {**source, **bad})
    with pytest.raises(ValueError):
        evaluation_copy({**pred, 'originalAudio': {**source['originalAudio'], 'offsetSeconds': 0}}, source)
    with pytest.raises(ValueError):
        evaluation_copy({**pred, 'arrangement': {'measureMap': [4, 2]}}, source)


def test_gate_uses_unrounded_score():
    assert not meets_target(.934999, .935) and meets_target(.935, .935)
    assert not meets_target(None, .935)
    with pytest.raises(ValueError):
        meets_target(1., float('nan'))


def test_cli_retains_failed_target_report_and_hashes_the_unmodified_input(tmp_path, monkeypatch, capsys):
    ref, pred = choir()
    pred['parts'][0]['notes'][0]['midi'] += 1
    pred['source'] = dict(kind='audio', pipeline=dict(jobId='job'))
    source = dict(id='job', timeSignature=[4, 4], tempo=120, measures=4,
                  originalAudio=pred.pop('originalAudio'), source=pred['source'])
    argv = ['arrangement_similarity', '--target', '.95']
    hashes = {}
    for name, item in dict(reference=ref, candidate=pred, map=MAP, source=source).items():
        path = tmp_path / (name + '.json')
        path.write_text(json.dumps(item))
        hashes[name] = hashlib.sha256(path.read_bytes()).hexdigest()
        argv.extend(['--' + name, str(path)])
    monkeypatch.setattr(sys, 'argv', argv)
    assert main() == 1
    report = json.loads(capsys.readouterr().out)
    assert report['score'] == .9375 and report['passed'] and not report['meetsTarget']
    assert report['sha256'] == hashes
    assert json.loads((tmp_path / 'candidate.json').read_text()) == pred


def test_one_declared_register_cannot_hide_a_local_octave_flip():
    ref, pred = choir()
    for n in ref['parts'][0]['notes']:
        n['midi'] += 12
    pred['parts'][0]['notes'][2]['midi'] += 12
    before = deepcopy((ref, pred))
    unchanged = compare(ref, pred, MAP)
    checked = compare(ref, pred, MAP, reference_lead_octaves=-1)
    lead = checked.pop('leadAudit')
    baseline = unchanged.pop('leadAudit')
    assert checked == unchanged and checked['score'] == 1
    assert baseline['exact'] == baseline['asWritten'] == lead['asWritten']
    assert lead['asWritten']['matched'] == 1 and lead['referenceOctaves'] == -1
    assert lead['exact']['matched'] == 3 and lead['exact']['f1'] == .75
    assert lead['exact50ms'] == lead['exact']
    assert before == (ref, pred)
    for invalid in (1.0, True, 2, 'auto', [0, -1]):
        with pytest.raises(ValueError):
            compare(ref, pred, MAP, reference_lead_octaves=invalid)


def test_lead_gate_counts_one_attack_once_and_keeps_the_shorter_window_separate():
    ref, pred = choir()
    pred['parts'][0]['notes'][0]['start'] += .25
    pred['parts'][0]['notes'][1]['start'] += .251
    pred['parts'].append(voice('lead', 60, [4]))
    ref['parts'][0]['notes'][3].update(vocalDelivery='spoken')
    pred['parts'][0]['notes'][3].update(vocalDelivery='spoken')
    audit = compare(ref, pred, MAP, strict=False)['leadAudit']
    assert audit['exact']['reference'] == 3 and audit['exact']['predicted'] == 4
    assert audit['exact']['matched'] == 2 and audit['exact50ms']['matched'] == 1
    assert audit['exact']['f1'] == 4/7


def test_lead_threshold_can_fail_separately_from_structure(tmp_path, monkeypatch, capsys):
    ref, pred = choir()
    pred['parts'][0]['notes'][1]['midi'] -= 12
    args = ['similarity', '--lead-target', '.751', '--target', '.99']
    for name, obj in [('candidate', pred), ('reference', ref), ('map', MAP)]:
        path = tmp_path / name
        path.write_text(json.dumps(obj))
        args.extend(['--'+name, str(path)])
    monkeypatch.setattr(sys, 'argv', args)
    assert main() == 1
    result = json.loads(capsys.readouterr().out)
    assert result['meetsTarget'] and not result['leadAudit']['meetsTarget']
    assert result['leadAudit']['exact']['f1'] == .75
    args[2] = '.75'
    assert main() == 0


def test_reversed_quick_notes_do_not_pass_the_single_lead_gate(tmp_path, monkeypatch, capsys):
    ref, pred = choir()
    for score, pitches in ((ref, [65, 62, 60]), (pred, [62, 65, 60])):
        part = voice('lead', 60, [0, .25, .5])
        for note, pitch in zip(part['notes'], pitches):
            note.update(midi=pitch, duration=.25)
        score['parts'][0] = part
    args = ['similarity', '--lead-target', '.95']
    for name, obj in [('candidate', pred), ('reference', ref), ('map', MAP)]:
        path = tmp_path / name
        path.write_text(json.dumps(obj))
        args.extend(['--'+name, str(path)])
    monkeypatch.setattr(sys, 'argv', args)
    assert main() == 1
    result = json.loads(capsys.readouterr().out)['leadAudit']
    assert result['exact']['matched'] == 3
    assert result['ordered']['matched'] == 2
    assert result['targetMetric'] == 'ordered' and not result['meetsTarget']


def test_ordered_matching_handles_repeats_register_and_cut_without_reusing_notes():
    ref, pred = choir()
    ref['parts'][0] = voice('lead', 72, [0, .125, .25, 4])
    pred['parts'][0] = voice('lead', 60, [.125, .25, 4])
    for score in (ref, pred):
        for n in score['parts'][0]['notes']:
            n['duration'] = .125
    assert compare(ref, pred, MAP, strict=False)['leadAudit']['ordered']['matched'] == 0
    result = compare(ref, pred, MAP, reference_lead_octaves=-1)['leadAudit']
    assert result['ordered'] == result['exact']
    assert result['ordered']['matched'] == 3 and result['ordered']['reference'] == 4
    # An alternative valid pairing avoids a spurious inversion.
    ref['parts'][0]['notes'][1]['midi'] = pred['parts'][0]['notes'][0]['midi'] + 11
    pred['parts'][0]['notes'][0]['midi'] -= 1
    assert compare(ref, pred, MAP, reference_lead_octaves=-1)['leadAudit']['ordered']['matched'] == 3


@pytest.mark.parametrize('separate', [False, True])
def test_parallel_singers_and_chords_have_no_arbitrary_attack_order(separate):
    ref, pred = choir()
    for score in (ref, pred):
        if separate:
            score['parts'].append(voice('lead', 63, [.125]))
        else:
            score['parts'][0]['notes'].insert(0, dict(id='upper', midi=63, start=0, duration=.25))
    audit = compare(ref, pred, MAP)['leadAudit']
    assert audit['ordered'] is None and audit['targetMetric'] == 'exact'
    assert audit['exact']['matched'] == 5
