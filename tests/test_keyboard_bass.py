"""A quiet left hand under changing right-hand chords, on a pickup grid."""
import copy

import numpy as np
import pytest

from server.accompaniment_bass import exposed_bass
from server.backing_spectrum import BASE, FPS, TOP
from server.bass_line import VERSION


def phrase(shift=0, beat=.8):
    offset = -beat
    bank = np.zeros((round(22*beat*FPS), TOP-BASE+1))
    pitches = [43, 43, 42, 47, 40, 45, 47, 43]
    for i, bottom in enumerate(pitches):
        a, b = [round((x+2*i)*beat*FPS) for x in (1, 3)]
        col = bottom + shift - BASE
        # A lingering pedal, an octave and a much louder sustained upper dyad.
        bank[a:b, col] = np.linspace(8, 1, b-a)
        bank[b:b+2, col] = 1
        bank[a:b, col+7] = 7
        bank[a:b, col+12] = 23
        bank[a:b, col+16] = 32
        bank[a:b, col+19] = 27
        bank[a:b, col+23] = 15
    line = [dict(start=i*beat, end=(i+1)*beat, midi=m+shift-12,
                 sourceId='bass', evidenceOrigins=[VERSION]) for i, m in enumerate(pitches[:6], 16)]
    return {'piano': bank, 'other': .08*bank}, line, offset, pitches


@pytest.mark.parametrize('beat,shift', [(.56, 1), (.8, -2), (1., 3)])
def test_piano_attack_beats_its_own_decay_even_under_a_louder_octave(beat, shift):
    stems, line, offset, pitches = phrase(shift, beat)
    snapshot = copy.deepcopy(line)
    rows = exposed_bass(stems, line, beat, lambda: None, offset=offset)
    assert line == snapshot
    assert [n['midi'] for n in rows] == [p+shift for p in pitches]
    assert rows[-1]['end'] <= line[0]['start']
    for i, n in enumerate(rows):
        assert n['articulationEvidence'] == 'piano-attack' and n['sourceId'] == 'piano'
        assert abs(n['start'] - (1+2*i)*beat) <= 1/FPS
        assert n['start'] + .48*beat < n['end']
        if i:
            assert rows[i-1]['end'] <= n['start']


@pytest.mark.parametrize('reason', ['competing', 'pedal', 'foreign', 'single', 'overlap', 'isolated'])
def test_never_label_a_competing_stem_a_resonance_or_a_melody_as_the_left_hand(reason):
    stems, line, offset, _ = phrase()
    piano = stems['piano']
    if reason == 'competing':
        stems['other'] = np.roll(piano, 2, axis=1)
    if reason == 'pedal':
        piano[:, :55-BASE+1] = 0
        piano[:, 41-BASE] = 10
    if reason == 'foreign':
        line[0]['sourceId'] = 'manual'
    if reason == 'single':
        piano[:, 48-BASE:] = 0
    if reason == 'overlap':
        line[0]['start'] = 0.
    if reason == 'isolated':
        piano[round(5*.8*FPS):] = 0
    assert exposed_bass(stems, line, .8, lambda: None, offset=offset) == []
