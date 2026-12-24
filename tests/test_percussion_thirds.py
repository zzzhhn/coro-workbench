"""Percussion may alternate straight eighths with short-long triplet pairs."""
import pytest

from server.percussion_timing import repeated_hit_grids
from server.polyphonic_score import quantize_polyphonic_events
from server.score_rhythm import infer_part_rhythm


@pytest.mark.parametrize("interpret", [quantize_polyphonic_events, infer_part_rhythm])
@pytest.mark.parametrize("bpm", [74, 105, 158])
@pytest.mark.parametrize("fraction", [1/3, 2/3])
def test_repeated_thirds_preserve_onsets_stacks_and_end_each_beat(interpret, bpm, fraction):
    spb, offset = 60 / bpm, .119
    times = [0, .5, 1, 1, 1+fraction, 2, 2.5, 3, 3+fraction, 4, 4.5]
    positions = [t + (.009 if i == 4 else -.008 if i == 8 else 0) for i, t in enumerate(times)]
    events = [[offset + t*spb, offset + t*spb + .01, midi, .72]
              for t, midi in zip(positions, [42, 36, 38, 42, 36, 42, 36, 38, 36, 42, 36])]
    score, _ = interpret(events, {"bpm": bpm, "offsetSeconds": offset}, 10, "vp", percussion=True)
    assert [n["start"] for n in score] == pytest.approx(times)
    assert [n["duration"] for n in score[2:5]] == pytest.approx([fraction, fraction, 1-fraction])
    assert [n["duration"] for n in score[7:9]] == pytest.approx([fraction, 1-fraction])


@pytest.mark.parametrize("interpret", [quantize_polyphonic_events, infer_part_rhythm])
def test_straight_sixteenths_and_syncopations_do_not_turn_into_tuplets(interpret):
    positions = [0, .25, .5, 1, 1.375, 2, 2.25, 2.5, 3, 3.375, 4, 4.5]
    events = [[t*.5, t*.5 + .01, 38, .7] for t in positions]
    score, _ = interpret(events, {"bpm": 120, "offsetSeconds": 0}, 3, "vp", percussion=True)
    assert [n["start"] for n in score] == pytest.approx(positions)


@pytest.mark.parametrize('interpret', [quantize_polyphonic_events, infer_part_rhythm])
@pytest.mark.parametrize('shift, fraction', [(-.016, 1/3), (.014, 2/3), (-.014, 3/8)])
def test_whole_stroke_pair_can_push_or_lay_back_without_changing_its_subdivision(interpret, shift, fraction):
    seconds = .55
    attacks = [1, 1+fraction, 3, 3+fraction]
    events = [[a*seconds+shift, a*seconds+shift+.04, m, .7] for a,m in zip(attacks, [38,36,38,36])]
    score, _ = interpret(events, {'bpm': 60/seconds, 'offsetSeconds': 0}, 5, 'vp', percussion=True)
    assert [n['start'] for n in score] == pytest.approx(attacks)
    assert [n['duration'] for n in score] == pytest.approx([fraction, 1-fraction]*2)
    assert repeated_hit_grids([a + .04 for a in attacks], seconds) == {}


def test_no_spurious_triplet_from_stacks_far_recurrence_or_a_mixed_beat():
    assert repeated_hit_grids([0, 1/3, 2/3, 2, 1/3+2], .5) == {0: 3, 2: 3}
    assert repeated_hit_grids([0, 1/3, 2, 2/3+2], .5) == {}
    assert repeated_hit_grids([0, 0, 1/3, 1/3, 5, 5+1/3], .5) == {}
    assert repeated_hit_grids([0, 1/3, 1, 1+1/3, 1.5], .5) == {}
    assert repeated_hit_grids([0, 1/3, 2+1/3], .5) == {}


def test_early_hit_next_to_a_slow_beat_stays_inside_the_polyphonic_time_bound():
    positions = [.985, 1, 1+1/3, 2, 2+1/3]
    events = [[t*3, t*3+.01, midi, .7] for t, midi in zip(positions, [42, 38, 36, 38, 36])]
    score, _ = quantize_polyphonic_events(events, {"bpm": 20, "offsetSeconds": 0}, 10, "vp", percussion=True)
    assert abs(score[0]["start"] - .985)*3 <= .025
    assert [n["start"] for n in score[1:]] == pytest.approx(positions[1:])


def test_drum_subdivisions_do_not_change_pitched_voices_or_erase_a_flam():
    positions = [0, 1/3, 2, 2+1/3]
    events = [[t*.5, t*.5+.12, 64, .7] for t in positions]
    grid = {"bpm": 120, "offsetSeconds": 0}
    score, _ = quantize_polyphonic_events(events, grid, 3, "voice")
    assert score[1]["start"] % .03125 == 0
    roll = events + [[.004, .04, 64, .6]]
    drums, _ = quantize_polyphonic_events(roll, grid, 3, "vp", percussion=True)
    assert drums[0]["start"] < drums[1]["start"] < drums[2]["start"]
    assert drums[2]["start"] == pytest.approx(1/3)
