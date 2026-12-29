"""A quiet upper root can sit above a repeated bass pedal."""
from copy import deepcopy

import numpy as np
import pytest

from server.backing_spectrum import BASE, FPS, TOP
from server.stem_harmony import analyze_accompaniment


def phrase(root, bpm, case='plain'):
    beat = 60 / bpm
    pedal = root - 2
    bass = []
    peaks = np.zeros((round((13 * beat + .3) * FPS), TOP - BASE + 1), np.float32)
    for start in (0, 6):
        a, b, c = [round((.3 + t * beat) * FPS) for t in (start, start+2, start+4)]
        peaks[a:b, pedal-BASE+np.array([0, 4, 7])] = [28, 22, 16]
        bass.append(dict(start=start, duration=1.45, midi=pedal-12))
        for t in (2.25, 3.5):
            bass.append(dict(start=start+t, duration=.4, midi=pedal-12 if case != 'moving' else root-8))
        held = peaks[b:c]
        held[:, root-BASE+np.array([4, 7, 10])] = [24, 30, 21]
        if case != 'missing' and not (case == 'one' and start):
            held[:, root-BASE] = 9
        if case == 'stagger':
            held[len(held)//2:, root-BASE] = 0
            held[:len(held)//2, root+4-BASE] = 0
        if case == 'passing':
            held[3:, root-BASE] = 0
        if case == 'flicker':
            held[::2, root-BASE] = 0
        if case == 'ninth':
            held[:, root+14-BASE] = 15
    before = deepcopy(bass)
    chords, audit = analyze_accompaniment(None, [dict(role='bass', notes=bass)], 12, bpm, .3,
                                          spectra={'other': peaks})
    assert before == bass
    return [c for c in chords if c['start'] in (2, 8)], audit


@pytest.mark.parametrize('root, bpm, name, inversion', [(50, 75, 'D', 'C'), (53, 116, 'F', 'Eb'), (57, 98, 'A', 'G')])
def test_hear_the_dominant_over_a_pedal_and_preserve_its_actual_bass(root, bpm, name, inversion):
    for case, suffix, extra in [('plain', '7', []), ('ninth', '9', [root+14])]:
        chords, audit = phrase(root, bpm, case)
        assert [c['symbol'] for c in chords] == [name+suffix+'/'+inversion] * 2
        assert all(c['pitches'] == [root, root+4, root+7, root+10, *extra] for c in chords)
        assert [c['start'] for c in audit['pedalDominants']] == [2, 8]


@pytest.mark.parametrize('case', ['one', 'missing', 'moving', 'stagger', 'passing', 'flicker'])
def test_a_diminished_triad_does_not_imply_an_unheard_dominant(case):
    _, audit = phrase(50, 105, case)
    assert 'pedalDominants' not in audit
