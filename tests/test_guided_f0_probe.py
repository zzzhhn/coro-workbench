import importlib.util
from pathlib import Path

import numpy as np
import pytest


spec = importlib.util.spec_from_file_location('guided_f0_probe', Path(__file__).resolve().parents[1] / 'scripts/probe-guided-vocal-f0.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def inputs():
    pitches = np.arange(58, 69, dtype=float)
    salience = np.zeros((len(pitches), 5))
    salience[2] = [.9, .8, .8, .8, .8]  # C4
    salience[7] = [.6, .0, .5, .5, .5]  # F4
    t = np.array([0., .02, .04, .06, .08])
    f0 = 440 * 2 ** ((np.array([65.2,65.,65.,72.,65.])-69)/12)
    return (t, salience, 440*2**((pitches-69)/12), t, f0, [1.,1.,0.,1.,1.], t, t)


def test_chosen_pitch_must_exist_in_this_mixture_and_silent_guide_is_not_a_label():
    result = probe.guided_f0(*inputs())
    assert np.allclose(result['strongestMidi'],60.)
    assert np.allclose(result['guidedMidi'][[0,4]],65.)
    assert np.isnan(result['guidedMidi'][1:4]).all()
    assert result['guideMidi'][0] == pytest.approx(65.2)
    assert not result['claimsSingerIdentity']


def test_map_two_performances_by_bar_not_audio_file_time_or_measured_pitch():
    t = np.array([2., 3., 5., 6.])
    result = probe.map_performance_time(t,[2,4,6],[1,2,4])
    assert np.allclose(result,[1,1.5,3,4])
    for a,b in [([2,2,6],[1,2,4]),([2,4,6],[1,0,4]),([3,4,6],[1,2,4])]:
        with pytest.raises(ValueError): probe.map_performance_time(t,a,b)


def test_no_extrapolation_past_audio_clock_and_top_four_are_not_guide_dependent():
    t,sal,freq,gt,f0,act,q,gq=inputs()
    result=probe.guided_f0(t,sal,freq,gt,f0,act,q,gq+2.)
    assert not np.isfinite(result['guidedMidi']).any()
    with pytest.raises(ValueError): probe.guided_f0(t[::-1],sal,freq,gt,f0,act,q,gq)
    sal[3,2]=float('nan')
    with pytest.raises(ValueError): probe.guided_f0(t,sal,freq,gt,f0,act,q,gq)
