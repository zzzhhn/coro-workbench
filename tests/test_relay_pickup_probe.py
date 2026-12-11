import importlib.util
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf


spec = importlib.util.spec_from_file_location('relay', Path(__file__).parents[1] / 'scripts/probe-relay-pickup.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def recordings(tmp_path, mix, x, y, rate=8000):
    paths = []
    for name, wave in zip(('mix', 'x', 'y'), (mix, x, y)):
        path = tmp_path / (name + '.wav')
        sf.write(path, wave, rate, subtype='FLOAT')
        paths.append(path)
    return paths


def test_each_explicit_pickup_starts_a_new_role_and_ignores_the_following_audio(tmp_path):
    sr = 8000
    one = .2 * np.sin(2 * np.pi * 220 * np.arange(sr * 2) / sr)
    mix = np.tile(one, 2)
    x = np.r_[one, .01 * one]
    y = np.r_[.01 * one, one]
    # Make the first phrase's tail indistinguishable from the second branch.
    x[12000:16000] = 0
    y[12000:16000] = one[12000:16000]
    paths = recordings(tmp_path, mix, x, y)
    cues = [[0., 1.5], [2., 3.5]]
    assert [row['branch'] for row in probe.check(*paths, cues)] == ['x', 'y']
    assert [row['branch'] for row in probe.check(paths[0], paths[2], paths[1], cues)] == ['y', 'x']
    assert probe.check(*paths, []) == []


def test_known_ambiguity_silence_and_a_conflicting_third_block_abstain(tmp_path):
    wave = np.tile([.1, -.1], 6000)
    for x, y, mix in [(wave, wave, wave), (wave, wave, wave * 0),
                      (np.r_[wave[:8000], wave[8000:] * .01], np.r_[wave[:8000] * .01, wave[8000:]], wave)]:
        paths = recordings(tmp_path, mix, x, y)
        assert probe.check(*paths, [[0, 1.5]])[0]['branch'] is None


def test_cues_and_source_clocks_must_be_unambiguous(tmp_path):
    wave = np.tile([.2, -.2], 8000)
    paths = recordings(tmp_path, wave, wave, -wave)
    for cues in ([[0, 1.4]], [[1, 2.5]], [[0, 1.5], [.25, 1.75]], [[float('nan'), 1.5]]):
        with pytest.raises(ValueError):
            probe.check(*paths, cues)
    sf.write(paths[1], wave, 16000, subtype='FLOAT')
    with pytest.raises(ValueError):
        probe.check(*paths, [[0, 1.5]])
