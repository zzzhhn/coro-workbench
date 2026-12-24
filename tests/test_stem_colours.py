"""Quieter chord members must be simultaneous, not just nearby in time."""
import numpy as np
import pytest

from server.backing_spectrum import BASE, FPS, TOP
from server.stem_harmony import analyze_accompaniment


def accompaniment(root, case='held'):
    peaks = np.zeros((5 * FPS, TOP - BASE + 1), np.float32)
    bass = []
    for onset in (0, 2):
        first = onset * FPS
        span = peaks[first:first + FPS]
        for degree, power in [(0, 28), (4, 26), (7, 18), (11, 8)]:
            span[:, root + degree - BASE] = power
        colour = span[:, root + 11 - BASE]
        if case == 'passing':
            colour[5:] = 0
        elif case == 'staggered':
            span[:15, root + 4 - BASE] = 0
            colour[15:] = 0
        elif case == 'flicker':
            colour[1::2] = 0
        elif case == 'isolated' and onset:
            colour[:] = 0
        elif case == 'dominant':
            span[:, root + 10 - BASE] = 23
        elif case == 'ninth':
            span[:, root + 14 - BASE] = 24
        bass.append(dict(start=2*onset + (2 if case == 'late bass' else 0), duration=2, midi=root-12))
    return analyze_accompaniment(None, [dict(role='bass', notes=bass)], 8, 120, 0, spectra={'other': peaks})


@pytest.mark.parametrize('root, name', [(48, 'C'), (51, 'Eb'), (57, 'A')])
def test_recovers_major_seventh_in_two_separate_returns(root, name):
    for case, suffix, extra in [('held', 'maj7', []), ('ninth', 'maj9', [root+14])]:
        chords, audit = accompaniment(root, case)
        assert chords == [dict(start=start, duration=2, symbol=name+suffix,
                               pitches=[root, root+4, root+7, root+11, *extra]) for start in (0, 4)]
        assert [c['frames'] for c in audit['recurrentSevenths']] == [FPS, FPS]


@pytest.mark.parametrize('case', ['passing', 'isolated', 'staggered', 'late bass', 'flicker', 'dominant'])
def test_a_lone_or_disputed_colour_does_not_change_another_chord(case):
    chords, audit = accompaniment(55, case)
    assert chords and 'recurrentSevenths' not in audit
    assert all(66 not in c['pitches'] for c in chords)
