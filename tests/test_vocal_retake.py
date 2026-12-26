"""Only contemporaneous recording evidence can change singer or register."""
from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from server import backing_spectrum, vocal_retake as retake


RATE = 16000


def _write(directory, vocal, mixed):
    for name, values in [('stem-vocals', vocal), ('analysis', mixed)]:
        sf.write(directory / f'{name}.wav', np.column_stack([values, values]), RATE)


def _hz(midi):
    return 440 * 2**((midi - 69) / 12)


def _returns(directory, issue):
    x = np.zeros(12 * RATE)
    notes, clocks, relays = [], {}, []
    rng = np.random.default_rng(535)
    for take, onset in enumerate((1, 8)):
        relays.append(dict(startSeconds=onset, witnessSeconds=9-onset, endSeconds=onset+1.8,
                           method=retake.RELAY_VERSION))
        for j, midi in enumerate([55, 57, 58, 56, 55]):
            start = onset + j * .36
            a = round((start + take * .012) * RATE)
            t = np.arange(round(.36 * RATE)) / RATE
            phase = 2*np.pi*_hz(midi)*t + .09*np.sin(32*t)
            noise = np.random.default_rng(312+j).normal(0, .022, len(t))
            high = .19*np.sin(2*phase) + .1*np.sin(4*phase) + .07*np.sin(6*phase) + noise
            low = .1*np.sin(phase) + .055*np.sin(3*phase)
            if issue == 'no high':
                high = noise
            if issue == 'no partials':
                high = .19*np.sin(2*phase) + noise
            if take and issue == 'missing vowel' and j == 2:
                high = rng.normal(0, .03, len(t))
            if take and issue != 'all copied':
                low *= -1.
            x[a:a+len(t)] = high + low
            key = f'{take}-{j}'
            clocks[key] = dict(sourceStartSeconds=start, sourceEndSeconds=start+.36)
            notes.append(dict(id=key, midi=midi))
    _write(directory, x, np.zeros_like(x) if issue == 'mix' else .8*x)
    if issue == 'one way':
        relays.pop()
    if issue == 'changed':
        notes[-1]['midi'] -= 1
    proofs = [dict(notes=[n['id'] for n in notes[:5]])]
    if issue == 'no proof':
        proofs.clear()
    return notes, clocks, proofs, relays


def _observe(directory, issue):
    args = _returns(directory, issue)

    def allowed(n):
        return not (issue == 'locked' and n['id'] == '1-3')

    with (sf.SoundFile(directory/'stem-vocals.wav') as v, sf.SoundFile(directory/'analysis.wav') as mix):
        return list(retake.confirmed_returns(*args, allowed, v, mix, lambda: None))


def test_verified_upper_vowels_use_one_delay_for_the_whole_return(tmp_path):
    result, = _observe(tmp_path, '')
    assert result['offsetSamples'] == round(7.012 * RATE)
    assert result['notes'] == [f'1-{i}' for i in range(5)]
    assert result['witness'] == [f'0-{i}' for i in range(5)]


@pytest.mark.parametrize('issue', ['all copied', 'missing vowel', 'no high', 'mix', 'no proof',
                                   'changed', 'locked', 'one way', 'no partials'])
def test_incomplete_or_undifferentiated_repeat_does_not_change_register(tmp_path, issue):
    assert _observe(tmp_path, issue) == []


@pytest.mark.parametrize('problem', ['', 'weak', 'locked', 'late'])
def test_turn_protects_anchors_and_requires_all_syllables(monkeypatch, problem):
    notes = [dict(id=i, midi=m) for i, m in enumerate([69, 56, 55, 67, 55, 56, 70])]
    timing = {i: dict(sourceStartSeconds=i*.25, sourceEndSeconds=(i+1)*.25) for i in range(len(notes))}

    def allowed(n, keys=()):
        if n['id'] in (1, 2):
            assert {1, 2} <= keys
        return not (problem == 'locked' and n['id'] == 4)

    def support(v, m, start, stop, *args):
        return None if problem == 'weak' and start == .5 else np.array([.8, .75, .08])

    monkeypatch.setattr(retake, '_support', support)
    result = list(retake._later_drops(notes, timing, 0, 2., .9 if problem == 'late' else 2.,
                                      123, allowed, SimpleNamespace(samplerate=RATE), None, lambda: None))
    if problem:
        assert not result
    else:
        assert [r['notes'] for r in result] == [[1, 2, 4, 5]]


def _overlap(directory, problem):
    t = np.arange(3*RATE)/RATE
    steps = np.arange(300) / 100
    mix = np.zeros_like(t)
    partner = np.zeros_like(t)
    f0 = np.zeros_like(steps)
    notes, clock = [], []
    for i, (a, b, midi) in enumerate([(.25, 1., 72), (1., 1.25, 63), (1.25, 1.5, 62), (1.5, 2., 72)]):
        key = f'sung-{i}'
        notes.append(dict(id=key, start=a*2, duration=(b-a)*2, midi=midi, origin='transcribed'))
        clock.append(dict(noteId=key, sourceStartSeconds=a, sourceEndSeconds=b, scoreStartSeconds=a,
                          scoreEndSeconds=b, sourceIds=[str(i)], fallback=False))
        sel = (t >= a) & (t < b)
        ph = 2*np.pi*_hz(midi)*t[sel]
        mix[sel] = .14*np.sin(ph) + .07*np.sin(2*ph)
        f0[(steps >= a) & (steps < b)] = _hz(midi)
    ph = 2*np.pi*_hz(72)*t
    partner[(t >= 1.) & (t < 1.5)] = 1.
    upper = partner*(.18*np.sin(ph)+.065*np.sin(2*ph))
    _write(directory, mix+upper, mix if problem == 'lost in mix' else mix+upper)

    def contour(pitch):
        return dict(time=steps, f0=pitch, activation=np.ones_like(steps))

    if problem == 'tie':
        notes[0]['tieTo'] = notes[1]['id']
    if problem == 'locked':
        notes[1]['locked'] = True
    if problem == 'gap':
        clock[0]['sourceEndSeconds'] -= .035
    if problem == 'word':
        clock[2]['wordId'] = 0
    if problem == 'mono':
        sf.write(directory/'analysis.wav', mix+upper, RATE)
    report = dict(stereoRegisters=dict(shortReplies=[dict(notes=['sung-3'], witness=['w'])]))
    return notes, clock, report, contour(f0), contour(np.full_like(steps, 0 if problem == 'no witness' else _hz(72)))


@pytest.mark.parametrize('problem', ['', 'no witness', 'lost in mix', 'tie', 'locked', 'gap', 'word', 'mono'])
def test_held_note_needs_two_simultaneous_contours_and_restorable_pickups(tmp_path, monkeypatch, problem):
    notes, clock, report, lead, partner = _overlap(tmp_path, problem)
    initial = deepcopy((notes, clock))
    monkeypatch.setattr(backing_spectrum, 'backing_contour', lambda folder: partner)
    result = retake.split_pickups(tmp_path, notes, clock, report, lead, lead, lambda: None)
    assert initial == (notes, clock)
    if problem:
        assert result is None
        return
    out, times, side, receipts = result
    assert out == [dict(notes[0], duration=2.5), notes[3]]
    assert [n['id'] for n in side[0]['notes']] == ['sung-1', 'sung-2']
    assert times[0]['sourceEndSeconds'] == times[0]['scoreEndSeconds'] == 1.5
    assert times[1] == clock[3] and not receipts
    assert side[0]['clocks'] == clock[:-1] and side[0]['before'] == notes[:-1]


@pytest.mark.parametrize('problem', ['', 'long delay', 'unverified', 'different pitch', 'silent', 'protected',
                                    'no consonant', 'one vowel only', 'broken witness', 'off grid'])
def test_a_changed_harmony_may_date_a_consonant_but_never_supplies_the_melody(tmp_path, problem, monkeypatch):
    # The upper line is steady. Its second syllable has a lower backing
    # pitch at the same time and a witness in a sampled refrain.
    ns, clock = [], []
    for key, start, duration in [('a', 1., .5), ('b', 1.5, .5), ('c', 15., 1.)]:
        ns.append(dict(id=key, start=start, duration=duration, midi=69, origin='transcribed'))
        clock.append(dict(noteId=key, sourceStartSeconds=start/2, sourceEndSeconds=(start+duration)/2,
                          scoreStartSeconds=start/2, scoreEndSeconds=(start+duration)/2,
                          sourceIds=[key], wordId=None, fallback=False))
    if problem == 'different pitch':
        ns[1]['midi'] = 70
    if problem == 'protected':
        ns[2]['locked'] = True
    if problem == 'broken witness':
        clock[1]['sourceStartSeconds'] += .05
    _write(tmp_path, np.zeros(RATE*9), np.zeros(RATE*9))
    sight = dict(sampleRate=RATE, witness=['a'], windows=[(7., 9., -7*RATE)])
    if problem == 'unverified':
        sight.pop('witness')
    if problem == 'long delay':
        sight['windows'][0] = (7., 9., -6*RATE)
    report = dict(stereoRegisters=dict(shortReplies=[sight]))
    side = [dict(id='h1', start=15., duration=.5, sourceStartMs=7500, sourceEndMs=7750, midi=69),
            dict(id='h2', start=15.5, duration=.5, sourceStartMs=7750, sourceEndMs=8000, midi=65)]
    if problem == 'no consonant':
        side.pop()
    if problem == 'off grid':
        side[0]['duration'] = .25
        side[1]['start'] = 15.25

    def support(vocal, mix, a, b, pitch, delta):
        assert pitch == 57 and delta == -7*RATE
        if problem == 'silent' or (problem == 'one vowel only' and a > 7.6):
            return None
        return np.array([.9, .75, .0])

    monkeypatch.setattr(retake, '_support', support)
    before = deepcopy((ns, clock))
    result = retake.split_unisons(tmp_path, ns, clock, report, side, lambda: None)
    assert (ns, clock) == before
    if problem:
        assert result is None
        return
    after, timed, proof, rolled = result
    assert after[:2] == ns[:2]
    assert [(n['start'], n['duration'], n['midi']) for n in after[2:]] == [(15., .5, 69), (15.5, .5, 69)]
    assert timed[-2]['sourceEndSeconds'] == timed[-1]['sourceStartSeconds'] == 7.75
    assert timed[-1]['sourceIds'] == ['h2'] and proof[0]['clock'] == clock[-1] and not rolled
