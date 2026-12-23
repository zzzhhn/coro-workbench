"""Short bass notes need their own cycles, not the neighbour's pitch window."""
import numpy as np
import pytest
import soundfile as sf

from server.bass_line import RATE, track_bass


def pluck(midi, duration=.06):
    t = np.arange(round(RATE*duration))/RATE
    phase = 2*np.pi*440*2**((midi-69)/12)*t
    return .4*(np.sin(phase) + .26*np.sin(2*phase))*np.minimum(1, np.minimum(t, duration-t)/.004)


def track(tmp_path, strokes, beat):
    audio = np.zeros(RATE)
    for onset, body in strokes:
        i = round(onset*RATE)
        audio[i:i+len(body)] += body
    path = tmp_path/'bass.wav'
    sf.write(path, audio, RATE)
    return track_bass(path, beat)


@pytest.mark.parametrize('midi,beat', [(40, .7), (43, .58), (48, .68)])
def test_two_independent_short_plucks_leave_a_rest(tmp_path, midi, beat):
    times = [.2, .2+beat/2]
    notes, report = track(tmp_path, [(s, pluck(midi)) for s in times], beat)
    assert [n['midi'] for n in notes] == [midi, midi]
    assert [n['start'] for n in notes] == pytest.approx(times, abs=.025)
    assert notes[0]['end'] < notes[1]['start'] - .1
    assert report['shortStrokes'] == [n['start'] for n in notes]


@pytest.mark.parametrize('case', ['lone', 'different', 'noise', 'quiet', 'late', 'few-cycles'])
def test_short_sound_cannot_borrow_credit_from_another(tmp_path, case):
    second = {'different': pluck(48), 'quiet': pluck(43)*.03,
              'noise': np.random.default_rng(42).uniform(-.4, .4, 240),
              'few-cycles': pluck(43, .025)}.get(case, pluck(43))
    strokes = [(.2, pluck(43))]
    if case != 'lone':
        strokes.append((.8 if case == 'late' else .45, second))
    notes, report = track(tmp_path, strokes, .64)
    assert not report['shortStrokes']
    assert not any(n['start'] < .3 for n in notes)


@pytest.mark.parametrize('slide', [0, 4])
def test_sustain_or_slide_is_not_a_double_attack(tmp_path, slide):
    t = np.arange(round(.48*RATE))/RATE
    phase = np.cumsum(2*np.pi*98*2**(slide*t/.48/12)/RATE)
    body = .35*np.sin(phase)*(1-.25*np.cos(20*np.pi*t))
    events, report = track(tmp_path, [(.1, body)], .64)
    assert not report['shortStrokes']
    if not slide:
        assert [n['midi'] for n in events] == [43]
