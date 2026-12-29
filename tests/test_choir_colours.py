"""Synthetic accompaniment on a pickup clock. No recording fixtures."""
import copy

import numpy as np
import pytest

from server.backing_spectrum import BASE, TOP, FPS
from server.choir_colours import bind, measure


@pytest.mark.parametrize('bpm', [56, 80, 118, 151])
def test_changes_can_anticipate_the_label_without_borrowing_the_count_in(bpm):
    step = 30 / bpm
    grid = dict(bpm=bpm, offsetSeconds=-step*8)
    spectrum = np.zeros((int(18*step*FPS), TOP-BASE+1))
    edge = round(7*step*FPS)
    spectrum[:edge, np.array([56, 60, 63, 67])-BASE] = 1
    spectrum[edge:, np.array([57, 60, 62, 65])-BASE] = 1
    spectrum[1, 75-BASE] = 1.2  # one-frame transient
    hits = measure({'piano': spectrum}, grid, 12, lambda: None)
    assert len(hits) == 24 and not any(hits[:8])
    assert set(hits[8]) == set(hits[14]) == {56, 60, 63, 67}
    assert set(hits[15]) == set(hits[-1]) == {57, 60, 62, 65}
    pedal = dict(id='a', midi=34, start=7.5, duration=4, velocity=.72)
    chord = dict(start=8, symbol='Bb', pitches=[46, 50, 53], duration=4)
    p = dict(parts=[dict(id='bass', notes=[pedal])], measures=3, chords=[chord],
             source={'analysis': {'rhythm': grid}})
    bind(p, hits)
    data = p['source']['analysis']['ensembleColours']
    snapshot = copy.deepcopy(data)
    assert [b['start'] for b in data['bars']] == [4, 8]
    assert all(b['bass'] == [pedal] for b in data['bars'])
    chord['pitches'][0] += 1
    pedal['start'] = 8
    assert data == snapshot


def test_no_cue_for_unvoiced_bed_bad_spectrum_or_out_of_range_tempo():
    quiet = np.zeros((100, TOP-BASE+1))
    for bpm, value in [(120, 0), (120, float('nan')), (180, 1), (40, 1)]:
        peaks = quiet.copy()
        peaks[:, 20:24] = value
        assert not any(measure({'other': peaks}, dict(bpm=bpm, offsetSeconds=0), 4, lambda: None))
