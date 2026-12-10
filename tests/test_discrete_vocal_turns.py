from copy import deepcopy

import numpy as np
import pytest

from server.discrete_vocal_turns import suggest_turns


def fixture(pattern, durations=None, edge=False):
    durations = durations or [.1] * len(pattern)
    time = np.arange(0, .9, .01)
    midi = np.zeros_like(time) + 60.
    start = .20
    for center, duration in zip(pattern, durations):
        midi[(time >= start - 1e-6) & (time < start + duration - 1e-6)] = center
        start += duration
    events = [{'id': 'game-0', 'midi': 60, 'start': .20, 'end': start}]
    contour = {'time': time, 'f0': 440. * 2 ** ((midi - 69) / 12), 'activation': np.ones_like(time)}
    return events, contour, lambda _: edge


@pytest.mark.parametrize('pattern,shape', [([60, 62, 60], 'upper-neighbour-return'),
    ([60, 58, 60], 'lower-neighbour-return'), ([62, 60, 59, 60], 'turn-shape'),
    ([60, 59, 62, 60], 'double-neighbour-shape')])
def test_proposes_real_split_with_source_and_outer_timing_intact(pattern, shape):
    events, contour, attack = fixture(pattern)
    original = deepcopy(events)
    notes, edits = suggest_turns(events, contour, attack)
    assert events == original
    assert [note['midi'] for note in notes] == pattern
    assert notes[0]['start'] == events[0]['start']
    assert notes[-1]['end'] == events[0]['end']
    assert edits[0]['kind'] == shape
    assert all(note['sourceId'] == events[0]['id'] for note in notes)


@pytest.mark.parametrize('pattern,durations,edge', [([59, 60, 62], None, False),
    ([60, 61, 60, 61, 60], None, False), ([60, 62, 60], [.1, .24, .10], False),
    ([60, 62, 60], None, True), ([60, 60, 60], None, False),
    ([60, 64, 60], None, False)])
def test_protects_straight_slide_vibrato_long_note_attack_and_wide_leap(pattern, durations, edge):
    events, contour, attack = fixture(pattern, durations, edge)
    assert suggest_turns(events, contour, attack) == (events, [])


def test_protects_voicing_gap():
    events, contour, attack = fixture([60, 62, 60])
    mask = (contour['time'] >= .29) & (contour['time'] <= .33)
    contour['activation'][mask] = 0.
    assert suggest_turns(events, contour, attack) == (events, [])


def test_protects_aligned_word_boundary():
    events, contour, attack = fixture([60, 62, 60])
    events[0]['wordBoundaries'] = [.30]
    assert suggest_turns(events, contour, attack) == (events, [])
