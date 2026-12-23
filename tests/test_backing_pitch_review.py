from copy import deepcopy

import numpy as np

from server.backing_pitch_review import RATE, review


def tone(pitch):
    t = np.arange(2 * RATE) / RATE
    return (.1 * np.sin(2 * np.pi * t * 440 * 2 ** ((pitch - 69) / 12))).astype('float32')


def test_neighbour_needs_both_sources_and_preserves_input():
    events = [{'start': .2, 'end': 1.2, 'midi': 65}]
    original = deepcopy(events)
    for pitch in (64, 66):
        backing = tone(pitch)
        assert [p['candidate'] for p in review(events, backing, backing, tone(71))] == [pitch]
        assert not review(events, backing, np.zeros_like(backing), tone(71))
        assert not review(events, backing, tone(65), tone(71))
        assert not review(events, backing, backing, backing)
    assert events == original


def test_short_turn_manual_pitch_spoken_and_late_boundary_are_left_alone():
    n = {'start': .1, 'end': .8, 'midi': 61}
    events = [dict(n, end=.32), dict(n, origin='manual'), dict(n, vocalDelivery='spoken'),
              dict(n, start=1.99, end=2.5), dict(n, midi=None)]
    samples = tone(60)
    assert not review(events, samples, samples, tone(69))


def test_shift_is_relative_to_the_stems_not_the_written_score():
    n = {'start': .1, 'end': .78, 'midi': 61}
    samples = tone(60)
    side = samples.copy()
    side[:RATE] = 0
    assert not review([n], samples, side, tone(67))
    assert review([n], samples, side, tone(67), 1)[0]['candidate'] == 60
