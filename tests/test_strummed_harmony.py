"""A chord symbol may mask a moving middle voice over a plucked pedal."""
import numpy as np
import pytest

from server.backing_spectrum import BASE, FPS, TOP
from server.stem_harmony import _chroma
from server.strummed_harmony import hear_changes


def progression(root, bpm, case='plain'):
    beat = 60 / bpm
    plucks = []
    peaks = np.zeros((int(FPS * (beat*16 + 1)), TOP - BASE + 1), np.float32)
    for i in range(16):
        if case != 'one' or i < 4:
            plucks.append(dict(sourceId='guitar', midi=root, start=i*beat+.4,
                               articulationEvidence='repeated-pluck'))
        a = round(FPS * (.4+i*beat))
        notes = peaks[a:a+int(.85*FPS*beat)]
        for step, height in [(0, 38), (3, 23), (14, 8), (9 if i//4 % 2 else 10, 9)]:
            notes[:, root+step-BASE] = height
        if case == 'flicker':
            notes[::2, root+9-BASE:] = 0
        if case == 'alternate':
            notes[::2, root+3-BASE] = 0
            notes[1::2, root+9-BASE:] = 0
        if case == 'rival':
            notes[:, root+9-BASE:root+11-BASE] = 9
    symbol = {48:'C', 53:'F', 51:'Eb'}[root]+'m'
    chord = dict(start=0, duration=16, pitches=[root, root+3, root+7], symbol=symbol)
    return hear_changes([chord], plucks, {'guitar': _chroma(peaks)}, beat, .4)


@pytest.mark.parametrize('root, bpm', [(48, 90), (51, 115), (53, 74)])
def test_repeated_shells_split_a_pedal_without_altering_the_root(root, bpm):
    chords, evidence = progression(root, bpm)
    assert [(c['start'], c['duration']) for c in chords] == [(i*4, 4) for i in range(4)]
    assert [c['pitches'] for c in chords] == [[root, root+3, root+7, root+x, root+14] for x in (10, 9, 10, 9)]
    assert [r['start'] for r in evidence] == [0, 4, 8, 12]
    assert all(c['symbol'].endswith('m9' if i%2 == 0 else 'm6/9') for i, c in enumerate(chords))


@pytest.mark.parametrize('case', ['one', 'flicker', 'alternate', 'rival'])
def test_no_colour_from_a_single_strum_pattern_or_noncoincident_partial(case):
    chords, evidence = progression(48, 100, case)
    assert not evidence and len(chords) == 1 and chords[0]['symbol'] == 'Cm'
