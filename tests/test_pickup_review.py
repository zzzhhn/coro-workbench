"""Repeated synthetic entries. No recording, score, or model is required."""
from copy import deepcopy
import json
from pathlib import Path
import runpy

import numpy as np
import pytest
import soundfile as sf

review_pickups = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / 'scripts' / 'review-audition-pickups.py')
)['review_pickups']


def example(path, attacks=(-.5, -.5), *, bpm=108, pitch=71, wrong=False, noise=False,
            backing=False, stop=.7, scoop=False):
    rate = 16000
    beat = 60 / bpm
    # A leading rest was cut. Use the source clock when probing the recording.
    offset = -.17
    samples = np.arange(round(18 * beat * rate)) / rate
    voice = np.zeros_like(samples)
    accompaniment = np.zeros_like(samples)
    rng = np.random.default_rng(9)
    notes = []
    for i, early in enumerate(attacks):
        start = 4 + i * 8
        at = offset + (start + 4) * beat
        frequency = 440 * 2 ** ((pitch - 69) / 12)
        if scoop:
            below = np.clip((at - samples) / beat * 4 - .6, 0, 1)
            phase = 2 * np.pi * frequency * np.cumsum(2 ** (-below / 12)) / rate
        else:
            phase = 2 * np.pi * frequency * samples
        signal = .15 * np.sin(phase) + .04 * np.sin(phase * 2)
        if noise:
            signal = .06 * rng.standard_normal(samples.shape)
        voice += signal * ((samples >= at + early * beat) & (samples < at + stop * beat))
        if backing:
            accompaniment += .38 * np.sin(phase * .75) * ((samples >= at) & (samples < at + beat))
        notes.extend([dict(id=f'n{i}', start=start, duration=.75, midi=pitch, velocity=.7),
                      dict(id=f'answer{i}', start=start+.75, duration=.5, midi=pitch-2, velocity=.6)])
    mix = voice + accompaniment if not wrong else np.zeros_like(voice)
    sf.write(path / 'original.wav', np.column_stack((mix, mix)), rate)
    sf.write(path / 'stem-vocals.wav', voice, rate)
    clock = dict(offsetSeconds=offset, tempo=bpm)
    (path / 'project.json').write_text(json.dumps(dict(originalAudio=clock)))
    return dict(timeSignature=[4, 4], tempo=bpm, measures=4, parts=[
        dict(id='upper', role='harmony', notes=notes)],
        arrangement=dict(measureMap=[2, 3, 4, 5], locks=[]))


@pytest.mark.parametrize('tempo,pitch', [(81, 62), (119, 73), (152, 78)])
def test_suggests_from_two_sources_without_rewriting_the_take(tmp_path, tempo, pitch):
    project = example(tmp_path, bpm=tempo, pitch=pitch)
    before = deepcopy(project)
    result = review_pickups(project, tmp_path)
    assert [c['bar'] for c in result] == [2, 4]
    assert [c['sourceBar'] for c in result] == [3, 5]
    for i, suggestion in enumerate(result):
        assert suggestion['partId'] == 'upper'
        assert suggestion['noteId'] == f'n{i}'
        assert suggestion['proposedStart'] == 3.5 + 8 * i
        assert suggestion['release'] == 4.75 + 8 * i
        assert suggestion['originalSeconds'] == pytest.approx(-.17 + (7.5 + 8 * i)*60/tempo, abs=.035)
    assert project == before


def test_band_can_become_louder_than_the_vowel_on_the_downbeat(tmp_path):
    assert len(review_pickups(example(tmp_path, backing=True), tmp_path)) == 2


@pytest.mark.parametrize('pitch', [55, 71, 85])
@pytest.mark.parametrize('delta', [-1, 1])
def test_a_steady_neighbour_is_not_an_early_entry(tmp_path, pitch, delta):
    score = example(tmp_path, pitch=pitch)
    for note in score['parts'][0]['notes']:
        note['midi'] += delta
    assert not review_pickups(score, tmp_path)


def test_an_upward_scoop_resolving_to_the_written_note_is_not_two_attacks(tmp_path):
    score = example(tmp_path, pitch=76, scoop=True)
    assert [e['bar'] for e in review_pickups(score, tmp_path)] == [2, 4]


@pytest.mark.parametrize('issue', ['meter', 'shift', 'trimmed', 'timebase', 'differentSource'])
def test_incompatible_sources_are_not_compared(tmp_path, issue):
    score = example(tmp_path)
    path = tmp_path / 'project.json'
    source = json.loads(path.read_text())
    if issue == 'meter':
        source['timeSignature'] = [3, 4]
    elif issue == 'shift':
        score['arrangement']['options'] = {'transpose': -1}
    elif issue == 'trimmed':
        source['measures'] = 4
    elif issue == 'timebase':
        source['parts'] = [{'symbols': [{'beat': 2, 'tool': 'tempo-rit'}]}]
    elif issue == 'differentSource':
        source['originalAudio']['url'] = '/api/audio/one/original.wav'
        score['originalAudio'] = {'url': '/api/audio/two/original.wav'}
    path.write_text(json.dumps(source))
    assert not review_pickups(score, tmp_path)


@pytest.mark.parametrize('options', [
    {'attacks': (0, 0)}, {'attacks': (-.5, 0)}, {'attacks': (-1, -1)},
    {'attacks': (-.22, -.22)}, {'noise': True}, {'wrong': True},
    {'backing': True, 'stop': -.1}, {'backing': True, 'attacks': (0, 0)},
])
def test_no_claim_for_mixed_or_wrong_timing(tmp_path, options):
    assert not review_pickups(example(tmp_path, **options), tmp_path)


@pytest.mark.parametrize('change', [
    'cut', 'priorLock', 'landingLock', 'speech', 'tie', 'slur', 'occupied',
    'rest', 'grace', 'silent', 'differentPhrase', 'octave', 'rate', 'percussion', 'rit',
    'replay', 'printed', 'collision', 'retained', 'otherVoice', 'polyphony', 'tuplet',
])
def test_ambiguous_or_unavailable_window_keeps_both_originals(tmp_path, change):
    project = example(tmp_path)
    part = project['parts'][0]
    notes = part['notes']
    if change == 'cut':
        project['arrangement']['measureMap'][0] = 1
    elif change.endswith('Lock'):
        bar = 1 if change == 'priorLock' else 2
        project['arrangement']['locks'] = [dict(first=bar, last=bar)]
    elif change in ('tie', 'slur', 'grace', 'speech', 'silent'):
        notes[0].update({'tie': dict(tieTo='answer0'), 'slur': dict(slurTo='answer0'),
                         'grace': dict(graceBefore=[{}]), 'speech': dict(vocalDelivery='spoken'),
                         'silent': dict(velocity=0)}[change])
    elif change in ('occupied', 'rest'):
        notes.insert(0, dict(id='old', start=3, duration=.75, midi=66 if change=='occupied' else None, velocity=.7))
    elif change == 'differentPhrase':
        notes[1]['midi'] += 1
    elif change == 'octave':
        for n in notes:
            n['midi'] += 12
    elif change == 'rate':
        project['tempo'] -= 9
    elif change == 'rit':
        part['symbols'] = [dict(beat=2, tool='tempo-rit')]
    elif change == 'replay':
        project['arrangement']['measureMap'] = [2, 3, 2, 3]
    elif change == 'printed':
        notes[0]['sourceRef'] = 'printed-note'
    elif change == 'retained':
        notes[0]['retainedLeadEvent'] = dict(id='event', midi=71, start=4, duration=.75)
    elif change == 'otherVoice':
        notes[1]['voice'] = '2'
    elif change == 'polyphony':
        notes.insert(2, dict(notes[1], id='second', midi=66))
    elif change == 'tuplet':
        notes[0]['sourceTuplet'] = dict(actual=3, normal=2)
    elif change == 'collision':
        other = dict(id='under', role='harmony', notes=[
            dict(id='crossing', start=3.5, duration=1, midi=71, velocity=.8)])
        project['parts'].append(other)
    elif change == 'percussion':
        part['role'] = 'percussion'
    assert not review_pickups(project, tmp_path)
