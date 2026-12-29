"""Key attacks are measured in the piano stem and never inferred from a pedal."""

from copy import deepcopy

import numpy as np
import pytest

from server.backing_spectrum import BASE, FPS, TOP
from server.choir_colours import bind, measure as colours
from server.keyboard_gestures import measure


@pytest.mark.parametrize('bpm, root', [(60, 45), (84, 47), (112, 51)])
def test_a_ringing_chord_has_only_one_attack_and_its_own_clock(bpm, root):
    grid = dict(bpm=bpm, offsetSeconds=-240 / bpm)
    step = FPS * 30 / bpm
    p = np.zeros((round(17 * step), TOP - BASE + 1))
    attack = round(step * 2)
    p[attack:, root - BASE] = 10
    p[attack:, root + 12 - BASE] = 3  # a partial of the held low key
    p[attack:, root + 7 - BASE] = 7
    p[attack:, root + 16 - BASE] = 5
    p[round(10 * step) :, root + 12 - BASE] = 14  # a new attack above it
    p[round(4 * step), root + 2 - BASE] = 19  # a single noisy frame
    spectra = {'piano': p}
    data = measure(spectra, grid, 12, lambda: None)
    assert sorted(data) == [4, 8]
    keys = data[4]['keys']
    assert keys[:2] == [[], []]
    assert keys[2][0] == [root, 100, round(1000 * attack / FPS)]
    assert all(k != root + 2 and k != root + 12 for cell in keys for k, _, _ in cell)
    assert all(ms is None for cell in keys[3:] for _, _, ms in cell)
    assert any(k == root + 12 and ms is not None for k, _, ms in data[8]['keys'][2])
    assert not measure(dict(spectra, guitar=p * 4), grid, 12, lambda: None)
    # An exposed keyboard phrase may span a real rest in the bass line.
    project = dict(
        source={'analysis': {'rhythm': grid}}, chords=[], measures=3, parts=[dict(id='bass', notes=[])]
    )
    bind(project, colours(spectra, grid, 12, lambda: None), keyboard=data)
    bars = project['source']['analysis']['ensembleColours']['bars']
    assert [b['bass'] for b in bars] == [[], []]
    snapshot = deepcopy(bars)
    keys[2][0][0] += 1
    assert bars == snapshot


@pytest.mark.parametrize('bpm,offset', [(0, 0), (60, float('nan')), (float('inf'), 0)])
def test_no_attacks_on_an_invalid_clock(bpm, offset):
    peaks = np.ones((FPS * 6, TOP - BASE + 1))
    assert not measure({'piano': peaks}, dict(bpm=bpm, offsetSeconds=offset), 4, lambda: None)
