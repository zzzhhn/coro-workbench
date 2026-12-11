"""Offline A/B phrase adjudication: synthetic audio only, no recordings or models."""
import hashlib
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('compare_lead_phrases', ROOT / 'scripts/compare-lead-phrases.py')
compare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compare)

JOB = 'a' * 32
RATE = 16_000
SPB = .5  # 120 bpm, offset 0: beat 2 is second 1
VOICE = ((1, .2), (2, .12), (3, .08), (4, .05))


def tone(midi, start_beat, end_beat, harmonics=VOICE, seconds=4.):
    time = np.arange(int(seconds * RATE)) / RATE
    hz = 440 * 2 ** ((midi - 69) / 12)
    phase = 2 * np.pi * hz * time + .2 * np.sin(2 * np.pi * 5 * time)
    wave = sum(amplitude * np.sin(harmonic * phase) for harmonic, amplitude in harmonics)
    # Short fades keep note edges from splashing over neighbouring frames.
    gate = np.clip(np.minimum(time - start_beat * SPB, end_beat * SPB - time) / .02, 0, 1)
    return wave * gate


def contour(segments, seconds=4.):
    time = np.arange(0, seconds, .01)
    f0 = np.zeros_like(time)
    for midi, start_beat, end_beat in segments:
        f0[(time >= start_beat * SPB) & (time < end_beat * SPB)] = 440 * 2 ** ((midi - 69) / 12)
    return {'time': time, 'f0': f0, 'activation': (f0 > 0).astype(float)}


def notes(*rows):
    return [{'id': f'n{i}', 'midi': midi, 'start': float(start), 'duration': float(end - start), 'velocity': .7}
            for i, (midi, start, end) in enumerate(rows)]


def project(lead):
    return {'id': JOB, 'title': 'private title', 'tempo': 120, 'parts': [
        {'id': 'game-vocals', 'role': 'lead', 'notes': lead},
        {'id': 'piano', 'role': 'instrument', 'notes': [{'id': 'p', 'midi': 40, 'start': 0, 'duration': 8}]}],
        'originalAudio': {'offsetSeconds': 0., 'tempo': 120}}


def build(tmp_path, a_notes, b_notes, *, lead, backing=None, contour_a, contour_b, receipt=False):
    """A frozen one-window protocol with a job, a saved B and a private output directory."""
    silence = np.zeros(4 * RATE)
    lead_wave = sum((tone(*row) for row in lead), silence)
    backing_wave = sum((tone(*row) for row in backing or []), silence)
    job, public = tmp_path / 'data' / JOB, tmp_path / 'public'
    candidate = public / 'one/B'
    (job / 'multi-source-models').mkdir(parents=True)
    (candidate / 'fcpe').mkdir(parents=True)
    instrumental = .1 * np.sin(2 * np.pi * 82.4 * np.arange(len(silence)) / RATE)
    for name, wave in (('stem-lead.wav', lead_wave), ('stem-backing.wav', backing_wave),
                       ('stem-vocals.wav', lead_wave + backing_wave), ('original.wav', lead_wave + backing_wave + instrumental)):
        sf.write(job / name, wave, RATE, subtype='FLOAT')
    np.savez_compressed(job / 'multi-source-models/vocals-fcpe.npz', **contour(contour_a))
    np.savez_compressed(candidate / 'fcpe/vocals-fcpe.npz', **contour(contour_b))
    (job / 'project.json').write_text(json.dumps(project(a_notes)))
    (candidate / 'project.json').write_text(json.dumps(project(b_notes)))
    digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()  # noqa: E731
    if receipt:
        (candidate / 'receipt.json').write_text(json.dumps({'outputs': {'project.json': digest(candidate / 'project.json')}}))
    freeze = {'protocol': 'test', 'songs': {'one': {
        'jobId': JOB, 'tempo': 120, 'originalOffsetSeconds': 0.,
        'baselineSha256': {'project.json': digest(job / 'project.json'), 'stem-vocals.wav': digest(job / 'stem-vocals.wav')},
        'windows': [{'id': 'one-1', 'kind': 'test', 'startBeat': 0, 'endBeat': 8}]}}}
    (public / 'FREEZE.json').write_text(json.dumps(freeze))
    return public / 'FREEZE.json', tmp_path / 'data', tmp_path / 'private'


def run(tmp_path, *args, **kwargs):
    freeze, jobs, output = build(tmp_path, *args, **kwargs)
    return compare.adjudicate(freeze, jobs, output)['windows'][0]


def test_regions_compare_absolute_pitch_rests_and_attacks_on_the_beat_line():
    a = notes((60, 0, 2), (60, 2, 3), (62, 3, 4))
    b = notes((60, 0, 3), (74, 3, 3.5), (65, 5, 6))
    regions = compare.differing_regions(a, b, 0, 8)
    assert [(r['kind'], r['startBeat'], r['endBeat'], r['a'], r['b']) for r in regions] == [
        ('reattack', 2., 2., 60, 60), ('octave', 3., 3.5, 62, 74), ('a-only', 3.5, 4., 62, None), ('b-only', 5., 6., None, 65)]
    assert regions[0]['attackIn'] == 'A'
    assert compare.differing_regions(a, a, 0, 8) == []
    # The same pitch class an octave apart is a difference; only notes inside the window count.
    assert compare.differing_regions(notes((60, 0, 1)), notes((72, 0, 1)), 0, 8)[0]['kind'] == 'octave'
    assert compare.differing_regions(notes((60, 9, 10)), notes((62, 9, 10)), 0, 8) == []


def test_identical_lines_keep_a_without_measuring_anything(tmp_path):
    line = notes((60, 0, 2), (64, 2, 4))
    window = run(tmp_path, line, line, lead=[(60, 0, 2), (64, 2, 4)], contour_a=[], contour_b=[])
    assert (window['decision'], window['status'], window['supported']) == ('keep-A', 'identical', False)
    assert window['regions'] == [] and window['sameBeats'] == 8


def test_b_is_only_offered_for_listening_when_cross_evidence_agrees(tmp_path):
    sung = [(60, 0, 2), (64, 2, 4)]
    window = run(tmp_path, notes((60, 0, 2), (60, 2, 4)), notes((60, 0, 2), (64, 2, 4)), lead=sung,
                 contour_a=sung, contour_b=sung, receipt=True)
    assert (window['decision'], window['status'], window['supported']) == ('B-listen-only', 'B-supported', True)
    assert window['replacesScore'] is False and window['splices'] is False
    region = window['regions'][0]
    assert (region['kind'], region['verdict'], region['startSeconds'], region['endSeconds']) == ('pitch', 'B-supported', 1., 2.)
    measured = region['measurements']
    assert measured['B']['combMix']['state'] == measured['B']['combVocals']['state'] == measured['B']['contourA']['state'] == 'yes'
    assert measured['A']['combVocals']['state'] == 'no'


def test_a_semitone_neighbour_is_resolved_by_the_stronger_comb_and_both_contours(tmp_path):
    sung = [(72, 0, 4)]
    window = run(tmp_path, notes((73, 0, 4)), notes((72, 0, 4)), lead=sung, contour_a=sung, contour_b=sung)
    assert window['decision'] == 'B-listen-only'
    swapped = run(tmp_path / 'swapped', notes((72, 0, 4)), notes((73, 0, 4)), lead=sung, contour_a=sung, contour_b=sung)
    assert (swapped['decision'], swapped['status']) == ('keep-A', 'A-supported')


def test_b_agreeing_only_with_its_own_input_stays_unknown(tmp_path):
    # Two voices: each line follows the contour of its own input. Neither is confirmed.
    window = run(tmp_path, notes((60, 0, 4)), notes((64, 0, 4)), lead=[(64, 0, 4)], backing=[(60, 0, 4)],
                 contour_a=[(60, 0, 4)], contour_b=[(64, 0, 4)])
    assert (window['decision'], window['status'], window['supported']) == ('keep-A', 'unknown', False)
    assert '两个声部' in window['regions'][0]['basis'][0]
    assert 'KARA2 伴唱分支' in window['regions'][0]['identityContext']


def test_mixed_evidence_keeps_a_and_is_never_decided_by_counting(tmp_path):
    sung = [(64, 0, 1), (64, 1, 2), (64, 2, 3), (62, 4, 6)]
    a = notes((60, 0, 1), (60, 1, 2), (60, 2, 3), (62, 4, 6))
    b = notes((64, 0, 1), (64, 1, 2), (64, 2, 3), (67, 4, 6))
    window = run(tmp_path, a, b, lead=sung, contour_a=sung, contour_b=sung)
    verdicts = [r['verdict'] for r in window['regions'] if r['kind'] != 'reattack']
    assert verdicts.count('B-supported') >= 1 and verdicts.count('A-supported') == 1
    assert window['differingBeatsByVerdict']['B-supported'] > window['differingBeatsByVerdict']['A-supported']
    assert (window['decision'], window['status'], window['supported']) == ('keep-A', 'mixed-evidence', False)


def test_many_unverifiable_differences_do_not_add_up_to_support(tmp_path):
    a = notes((60, 0, 4))
    b = notes(*[(62 + i % 3, i * .25, i * .25 + .25) for i in range(16)])
    window = run(tmp_path, a, b, lead=[(60, 0, 4)], contour_a=[(60, 0, 4)], contour_b=[(60, 0, 4)])
    assert window['notesStartingInWindow'] == {'A': 1, 'B': 16}
    assert (window['decision'], window['status']) == ('keep-A', 'unknown')
    assert all(r['verdict'] == 'unknown' for r in window['regions'])


@pytest.mark.parametrize('arm', ['A', 'B'])
def test_backing_only_pitch_is_not_evidence_for_a_solo_or_for_a_rest(tmp_path, arm):
    # Both trackers return the hook, even on a nominally isolated input. The
    # vocal effect is really present but only the backing stem supports it.
    hook = [(58, 2, 4)]; line = notes((58, 2, 4))
    a, b = (line, []) if arm == 'A' else ([], line)
    window = run(tmp_path, a, b, lead=[], backing=hook, contour_a=hook, contour_b=hook)
    region = window['regions'][0]
    assert region['measurements'][arm]['combBacking']['state'] == 'yes'
    assert region['verdict'] == 'unknown' and region['identityVeto']
    assert not window['supported'] and window['status'] == 'identity-unresolved'


OCTAVE_ERROR = ((1, .015), (2, .25), (4, .11), (6, .07))  # an upper note with a faint sub-harmonic


def test_octave_dispute_uses_the_repository_adjudicator_and_can_only_confirm_the_upper_octave(tmp_path):
    upper = [(67, 0, 4)]
    window = run(tmp_path, notes((55, 0, 4)), notes((67, 0, 4)), lead=[(55, 0, 4, OCTAVE_ERROR)],
                 contour_a=upper, contour_b=upper)
    region = window['regions'][0]
    assert region['kind'] == 'octave' and region['measurements']['octave']['vocals']['decision'] == 'upper_octave'
    assert (window['decision'], region['verdict']) == ('B-listen-only', 'B-supported')
    kept = run(tmp_path / 'upper-a', notes((67, 0, 4)), notes((55, 0, 4)), lead=[(55, 0, 4, OCTAVE_ERROR)],
               contour_a=upper, contour_b=upper)
    assert (kept['decision'], kept['status']) == ('keep-A', 'A-supported')


def test_a_really_lower_voice_leaves_the_octave_unknown_and_keeps_a(tmp_path):
    real_low = ((1, .06), (2, .25), (3, .08), (4, .15), (5, .03), (6, .05))
    window = run(tmp_path, notes((67, 0, 4)), notes((55, 0, 4)), lead=[(55, 0, 4, real_low)],
                 contour_a=[(55, 0, 4)], contour_b=[(55, 0, 4)])
    assert window['regions'][0]['measurements']['octave']['vocals']['decision'] == 'ambiguous'
    assert (window['decision'], window['status'], window['supported']) == ('keep-A', 'unknown', False)


def test_a_rest_is_supported_only_where_the_vocal_stem_is_quiet(tmp_path):
    a, b = notes((60, 0, 2), (60, 4, 6)), notes((60, 0, 2))
    quiet = run(tmp_path / 'quiet', a, b, lead=[(60, 0, 2)], contour_a=[(60, 0, 2)], contour_b=[(60, 0, 2)])
    assert (quiet['regions'][0]['kind'], quiet['regions'][0]['verdict'], quiet['decision']) == ('a-only', 'B-supported', 'B-listen-only')
    # Somebody sings another pitch there: A's pitch is absent, but that is not a rest.
    sung = [(60, 0, 2), (66, 4, 6)]
    loud = run(tmp_path / 'loud', a, b, lead=sung, contour_a=sung, contour_b=sung)
    assert (loud['regions'][0]['verdict'], loud['decision'], loud['status']) == ('unknown', 'keep-A', 'unknown')
    assert '并不安静' in loud['regions'][0]['basis'][0]
    # The note A wrote is really sung and B's own input has it too: A is supported.
    present = [(60, 0, 2), (60, 4, 6)]
    kept = run(tmp_path / 'present', a, b, lead=present, contour_a=present, contour_b=present)
    assert (kept['regions'][-1]['verdict'], kept['decision'], kept['status']) == ('A-supported', 'keep-A', 'A-supported')


def test_an_attack_only_difference_never_decides_a_window(tmp_path):
    sung = [(60, 0, 4)]
    window = run(tmp_path, notes((60, 0, 2), (60, 2, 4)), notes((60, 0, 4)), lead=sung, contour_a=sung, contour_b=sung)
    assert [r['kind'] for r in window['regions']] == ['reattack']
    assert window['regions'][0]['onsetHint']['state'] == 'unknown'
    assert (window['decision'], window['status'], window['attackOnlyDifferences']) == ('keep-A', 'unknown', 1)


def test_missing_audio_and_contours_degrade_to_unknown(tmp_path):
    sung = [(60, 0, 2), (64, 2, 4)]
    freeze, jobs, output = build(tmp_path, notes((60, 0, 2), (60, 2, 4)), notes((60, 0, 2), (64, 2, 4)), lead=sung,
                                 contour_a=sung, contour_b=sung)
    for name in ('stem-lead.wav', 'stem-backing.wav', 'original.wav', 'multi-source-models/vocals-fcpe.npz'):
        (jobs / JOB / name).unlink()
    window = compare.adjudicate(freeze, jobs, output)['windows'][0]
    assert (window['decision'], window['status']) == ('keep-A', 'unknown')
    assert window['availableEvidence'] == {'vocals': True, 'contourA': False, 'contourB': True}


def test_the_report_is_private_path_free_and_leaves_every_input_untouched(tmp_path):
    sung = [(60, 0, 2), (64, 2, 4)]
    freeze, jobs, output = build(tmp_path, notes((60, 0, 2), (60, 2, 4)), notes((60, 0, 2), (64, 2, 4)), lead=sung,
                                 contour_a=sung, contour_b=sung, receipt=True)
    inputs = [p for p in [*jobs.rglob('*'), *freeze.parent.rglob('*')] if p.is_file()]
    before = {p: (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).hexdigest()) for p in inputs}
    report = compare.adjudicate(freeze, jobs, output)
    assert {p: (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).hexdigest()) for p in inputs} == before
    assert sorted(p for p in [*jobs.rglob('*'), *freeze.parent.rglob('*')] if p.is_file()) == sorted(inputs)
    assert sorted(p.name for p in output.iterdir()) == ['ADJUDICATION.md', 'adjudication.json']
    assert report['private'] is True and report['modelInference'] is False and report['claimsMusicalCorrectness'] is False
    for name in ('adjudication.json', 'ADJUDICATION.md'):
        text = (output / name).read_text(encoding='utf-8')
        assert str(tmp_path) not in text and 'private title' not in text
    assert json.loads((output / 'adjudication.json').read_text())['windows'][0]['inputsVerified'] == {
        'A': {'project.json': True, 'stem-vocals.wav': True}, 'B': {'project.json': True}}
    assert '私有诊断' in (output / 'ADJUDICATION.md').read_text(encoding='utf-8')


def test_output_beside_the_listening_files_and_changed_inputs_are_refused(tmp_path):
    line = notes((60, 0, 4))
    freeze, jobs, output = build(tmp_path, line, line, lead=[(60, 0, 4)], contour_a=[], contour_b=[], receipt=True)
    with pytest.raises(ValueError, match='private directory'):
        compare.adjudicate(freeze, jobs, freeze.parent / 'private')
    with pytest.raises(ValueError, match='expected sha256'):
        compare.adjudicate(freeze, jobs, output, expected_sha='0' * 64)
    assert compare.main(['--freeze', str(freeze), '--jobs', str(jobs), '--output', str(freeze.parent)]) == 2
    (freeze.parent / 'one/B/project.json').write_text(json.dumps(project(notes((61, 0, 4)))))
    with pytest.raises(ValueError, match='B:project.json'):
        compare.adjudicate(freeze, jobs, output)
    (jobs / JOB / 'project.json').write_text(json.dumps(project(notes((62, 0, 4)))))
    with pytest.raises(ValueError, match='A:project.json'):
        compare.adjudicate(freeze, jobs, output)
    assert not output.exists()
