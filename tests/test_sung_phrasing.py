"""Keep syllables distinct from quiet inflections when writing a sung line."""

from types import SimpleNamespace

import numpy as np
import pytest

from server.sung_phrasing import articulate, spell


def single_voice(line):
    step = 0.16
    t = np.arange(96) * step
    field = SimpleNamespace(
        t=t,
        step=step,
        peak=np.tile(t, (3, 1)),
        core=np.zeros((3, len(t))),
        rawix=np.tile(np.arange(len(t)), (3, 1)),
        raw=np.zeros((3, len(t))),
        curve=np.zeros((3, len(t), 6)),
        activity=np.ones((3, len(t))) * 15,
        novel=np.ones((3, len(t))) * 12,
        voiced=np.zeros((3, len(t), 14)),
    )
    notes, clock = [], []
    for i, (midi, start, duration) in enumerate(line):
        key = f'n-{i}'
        a, b = start * 4 * step, (start + duration) * 4 * step
        notes.append(
            dict(midi=midi, start=start, duration=duration, velocity=0.8, id=key, origin='transcribed')
        )
        clock.append(
            dict(
                sourceIds=[key],
                noteId=key,
                fallback=False,
                wordId=None,
                sourceStartSeconds=a,
                sourceEndSeconds=b,
                scoreStartSeconds=a,
                scoreEndSeconds=b,
            )
        )
        cells = slice(round(4 * start), round(4 * (start + duration)))
        field.core[:2, cells] = midi
        field.voiced[:2, cells] = midi
    return field, notes, clock


@pytest.mark.parametrize('issue', ['none', 'no-return', 'scoop', 'continuation', 'fast'])
def test_two_independent_centres_on_a_return_after_a_breath(issue):
    from server.sung_phrasing import _landing
    field, notes, clock = single_voice([(62, 0, 1 if issue == 'continuation' else .5),
                                        (60, 1, .25), (63, 1.25, .5), (60, 1.75, .5)])
    notes[1]['slurTo'] = notes[2]['id'] = clock[2]['noteId'] = 'n-1-turn'
    clock[2]['sourceIds'] = ['n-1']
    if issue == 'no-return':
        notes[3]['midi'] = 65
    if issue == 'scoop':
        field.voiced[1, 4] = np.linspace(60, 63, 14)
    if issue == 'fast':
        clock[1]['sourceStartSeconds'] = clock[1]['sourceEndSeconds']-.12
    result = _landing(notes, {n['noteId']: n for n in clock}, [], field, steady=True)
    assert len(result) == (4 if issue == 'none' else 3)


@pytest.mark.parametrize('issue', ['none', 'vowel', 'locked', 'weak'])
def test_noise_before_a_sung_onset_keeps_its_clock_without_a_false_low_note(issue):
    from server.sung_phrasing import _low_asides
    f, notes, ts = single_voice([(64, 0, .5), (48, 2, .5)] + [(60, 2.5+j*.5, .5) for j in range(20)])
    f.raw[:2, 8] = 48
    f.voiced[:2, 8:10] = 0
    if issue == 'vowel':
        f.voiced[1, 8, :4] = 48
    if issue == 'weak':
        f.activity[1, 8] = 1
    protected = {'n-1'} if issue == 'locked' else set()
    expected = {'n-1'} if issue == 'none' else set()
    assert _low_asides(f, notes, protected) == (expected, expected)
    if expected:
        out, clock, _ = articulate(f, notes, ts, {}, ([], []))
        assert out[1] == dict(notes[1], vocalDelivery='spoken', unvoicedPickup=True)
        assert clock[1] == ts[1]


@pytest.mark.parametrize('issue', ['none', 'one-channel', 'no-breath', 'second-vowel'])
def test_a_neighbour_can_release_before_the_next_attack(issue):
    from server.vocal_articulation import _releases
    field, _, _ = single_voice([(59, 0, .5), (61, .5, .5), (59, 1, .5)])
    field.raw[:2, 2] = 61
    field.voiced[:2, 2, :5] = 59
    field.voiced[:2, 3] = 0
    if issue == 'one-channel':
        field.voiced[1, 2] = 59
    if issue == 'no-breath':
        field.voiced[1, 3] = 61
    if issue == 'second-vowel':
        field.raw[1, 3] = 61
    line = [SimpleNamespace(start=i*2, end=i*2+2, midi=p, reason='', spoken=False)
            for i, p in enumerate([59, 61, 59])]
    _releases(field, SimpleNamespace(ordered=lambda: line))
    assert line[1].end == (3 if issue == 'none' else 4)


@pytest.mark.parametrize('measured', [True, False])
def test_two_quiet_same_pitch_syllables_before_a_bend_need_two_decoders(measured):
    field, notes, clock = single_voice([(55, 0, 1), (62, 2, .25), (62, 2.25, .25),
                                        (62, 2.5, .25), (64, 2.75, .25)])
    field.raw[:2, 8:10] = 62
    if not measured:
        field.raw[1, 9] = 0
    field.activity[:2, 9] = 4
    field.novel[:2, 9] = 3
    notes[3]['slurTo'] = notes[4]['id']
    out, _, _ = articulate(field, notes, clock, {}, None)
    assert any(n['id'] == 'n-2' for n in out) == measured


def test_recurring_text_pulse_keeps_quiet_last_syllable_before_pitch_change():
    f, notes, clock = single_voice(
        [(64, 0.25 + i / 2, 0.5) for i in range(4)] + [(64, 2.25, 0.25), (65, 2.5, 0.5)]
    )
    f.activity[:, 9], f.novel[:, 9] = 4, 6
    out, times, _ = articulate(f, notes, clock, {}, ([], []))
    assert (out, times) == (notes, clock)


def test_second_attack_on_both_tracks_keeps_both_ends_of_a_rising_pair():
    f, ns, ts = single_voice([(64, 0, 0.5), (64, 0.5, 0.25), (66, 0.75, 0.25), (63, 1.5, 0.5)])
    f.activity[:2, 3] = 8
    f.novel[:2, 3] = 13
    f.curve[:2, 3, 1] = 3
    out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert (out, times) == (ns, ts)


def test_late_downbeat_is_not_pulled_back_to_before_the_sung_attack():
    f, ns, ts = single_voice(
        [
            (60, 0, 0.5),
            (62, 0.5, 0.5),
            (64, 1, 0.5),
            (65, 1.5, 0.5),
            (67, 2.25, 1),
            (69, 3.5, 0.5),
            (72, 4, 0.5),
        ]
    )
    out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert out[4]['start'] == 2.25
    assert times[4] == ts[4]


def test_a_recurring_lag_in_a_line_of_eighths_can_resolve_on_the_pulse():
    f, ns, ts = single_voice(
        [
            (60, 0, 0.5),
            (62, 0.5, 0.5),
            (64, 1, 0.5),
            (65, 1.5, 0.75),
            (67, 2.25, 1),
            (69, 3.5, 0.5),
            (72, 4, 0.5),
        ]
    )
    ts[2]['sourceStartSeconds'] += 0.04
    ts[3]['sourceStartSeconds'] += 0.08
    out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert (out[3]['duration'], out[4]['start']) == (0.5, 2)
    assert times[4]['sourceStartSeconds'] == ts[4]['sourceStartSeconds']


@pytest.mark.parametrize('attacked', [True, False])
def test_sliding_into_the_next_repeated_word_is_not_a_third_word(attacked):
    f, ns, ts = single_voice([(60, 0, 0.5), (60, 0.5, 0.25), (62, 0.75, 0.25), (62, 1, 0.5), (67, 1.5, 0.5)])
    f.activity[:2, 3] = 16 if attacked else 4
    f.curve[:2, 3, 1] = 10 if attacked else 1
    f.raw[:2, 2:4] = [60, 62]
    out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert [n['midi'] for n in out] == ([60, 60, 62, 62, 67] if attacked else [60, 62, 62, 67])
    if not attacked:
        assert times[1]['sourceIds'] == ['n-1', 'n-2']


@pytest.mark.parametrize('release', [False, True])
def test_a_quick_step_back_to_the_same_vowel_keeps_a_measured_release(release):
    f, ns, ts = single_voice([(64, 0, 0.5), (62, 0.5, 0.25), (64, 0.75, 0.75), (69, 1.5, 0.5)])
    f.activity[:2, 3] = 2
    f.novel[:2, 3] = 8
    if release:
        ts[2]['sourceStartSeconds'] += 0.1
    out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert [n['midi'] for n in out] == ([64, 62, 64, 69] if release else [64, 64, 69])
    if not release:
        assert times[1]['sourceIds'] == ['n-1', 'n-2']


def test_octave_flicker_has_one_attack_when_neither_contour_supports_the_low_start():
    f, notes, clock = single_voice([(62, 0, 0.5), (55, 0.5, 0.125), (67, 0.625, 1.125), (65, 1.75, 0.5)])
    f.core[:2, 2:7] = 67
    f.voiced[:2, 2:7] = 67
    f.activity[:, 2] = 5
    out, times, _ = articulate(f, notes, clock, {}, ([], []))
    assert [(n['midi'], n['duration']) for n in out] == [(62, 0.5), (67, 1.25), (65, 0.5)]
    assert times[1]['sourceIds'] == ['n-1', 'n-2']
    assert times[1]['sourceEndSeconds'] == clock[2]['sourceEndSeconds']
    assert times[1]['sourceStartSeconds'] == clock[1]['sourceStartSeconds']


@pytest.mark.parametrize('energy,expected', [(4, 1), (16, 2)])
def test_breathless_sustained_vowel_keeps_only_the_attested_attack(energy, expected):
    f, notes, clock = single_voice([(63, 0, 2), (63, 2, 1)])
    f.activity[:, 8], f.novel[:, 8] = energy, 2
    out, times, _ = articulate(f, notes, clock, {}, ([], []))
    assert len(out) == len(times) == expected
    assert out[-1]['start'] + out[-1]['duration'] == 3
    assert times[-1]['sourceEndSeconds'] == clock[-1]['sourceEndSeconds']


@pytest.mark.parametrize('pitch,exception', [(58, None), (67, 'loud'), (60, 'breath'), (61, 'linked')])
def test_a_fading_fall_is_a_release_not_a_new_syllable(pitch, exception):
    f, notes, clock = single_voice([(pitch, 1, 0.75), (pitch - 2, 1.75, 0.25), (pitch + 3, 3, 1)])
    f.activity[:2, 7] = 6
    f.curve[:2, 7, 5] = -6
    if exception == 'loud':
        f.curve[1, 7, 5] = 1
    if exception == 'breath':
        clock[0]['sourceEndSeconds'] -= 0.1
    if exception == 'linked':
        notes[0]['slurTo'] = 'n-1'
    out, times, _ = articulate(f, notes, clock, {}, None)
    if exception:
        assert (out, times) == (notes, clock)
    else:
        assert [(n['midi'], n['duration']) for n in out] == [(pitch, 1), (pitch + 3, 1)]
        assert times[0]['sourceIds'] == ['n-0', 'n-1']


@pytest.mark.parametrize('exception', [None, 'weak', 'one-track', 'late', 'unmeasured'])
def test_both_raw_onsets_and_consonants_can_restore_a_swallowed_pickup(exception):
    f, notes, clock = single_voice([(57, 0, 1), (60, 1.5, 0.5), (62, 2, 1)])
    f.raw[:2, 6:8] = [[58, 60], [58, 60]]
    f.core[:2, 6] = 58.1
    f.voiced[:2, 6] = 58.1
    if exception != 'unmeasured':
        clock[1]['sourceIds'] = ['game-6', 'game-7']
    if exception == 'weak':
        f.activity[:2, 7] = 2
    if exception == 'one-track':
        f.voiced[1, 7] = 58
    if exception == 'late':
        f.peak[1, 7] += 0.07
    out, times, _ = articulate(f, notes, clock, {}, None)
    if exception:
        assert (out, times) == (notes, clock)
    else:
        assert [(n['midi'], n['start']) for n in out] == [(57, 0), (58, 1.5), (60, 1.75), (62, 2)]
        assert times[2]['sourceStartSeconds'] == times[1]['sourceEndSeconds'] == f.peak[0, 7]
        assert times[2]['sourceIds'] == ['game-7'] and times[1]['sourceIds'] == ['game-6']


@pytest.mark.parametrize('change', ['continuous', 'stepped', 'second consonant', 'one contour', 'tied'])
def test_only_a_continuous_slide_into_a_held_pitch_takes_one_syllable(change):
    f, notes, clock = single_voice([(69, 0, 0.5), (65, 0.5, 0.25), (63, 0.75, 1)])
    f.voiced[:2, 2, :] = [65] * 7 + [64.6, 64.1, 63.4] + [63] * 4
    f.activity[:2, 3] = 5
    if change == 'stepped':
        f.voiced[:2, 2] = 65
    if change == 'one contour':
        f.voiced[1, 3] = 66
    if change == 'second consonant':
        f.activity[0, 3] = 14
    if change == 'tied':
        notes[1]['slurTo'] = notes[2]['id']
    out, times, _ = articulate(f, notes, clock, {}, None)
    if change == 'continuous':
        assert [(n['midi'], n['duration']) for n in out] == [(69, 0.5), (63, 1.25)]
        assert times[1]['sourceIds'] == ['n-1', 'n-2']
        assert times[1]['sourceEndSeconds'] == clock[2]['sourceEndSeconds']
    else:
        assert (out, times) == (notes, clock)


@pytest.mark.parametrize(
    'pitch,exception', [(60, None), (66, None), (56, 'missing'), (64, 'offbeat'), (62, 'different')]
)
def test_repeated_handover_turn_is_not_a_fictitious_pitch_or_another_consonant(pitch, exception):
    f, notes, clock = single_voice(
        [
            (m + pitch, t + x, d)
            for t in (0, 8.25 if exception == 'offbeat' else 8)
            for m, x, d in [(2, 0, 1), (1, 1, 0.5), (0, 1.5, 0.5)]
        ]
    )
    for n in notes[1::3]:
        i = round(4 * n['start'])
        f.voiced[1, i : i + 2] = 0
        f.voiced[[0, 2], i] = pitch + np.array([0.0] * 6 + [0.5, 1.2] + [2.0] * 6) - 12
        f.voiced[[0, 2], i + 1] = pitch - 10
        f.raw[[0, 2], i] = pitch + 0.6
        if exception == 'missing' and i > 10:
            f.voiced[2, i] = 0
        if exception == 'different' and i > 10:
            f.voiced[0, i, :7] += 2
    out, times, _ = articulate(f, notes, clock, {}, None)
    if exception:
        assert (out, times) == (notes, clock)
    else:
        assert len(out) == 8
        for a, b in ((1, 2), (5, 6)):
            assert out[a]['slurTo'] == out[b]['id']
            assert [out[a]['midi'] % 12, out[b]['midi'] % 12] == [pitch % 12, (pitch + 2) % 12]
            assert times[a]['sourceIds'] == times[b]['sourceIds']
            assert times[a]['sourceEndSeconds'] == times[b]['sourceStartSeconds']


@pytest.mark.parametrize('support', [True, False])
def test_returning_turn_may_start_beneath_the_previous_gate_only_with_a_shared_earlier_vowel(support):
    f, notes, clock = single_voice(
        [(m, t + x, d) for t in (0, 8) for m, x, d in [(63, 0, 1), (63, 1, 0.5), (59, 1.5, 0.5)]]
    )
    for k in (1, 4):
        i = int(4 * notes[k]['start'])
        f.voiced[[0, 2], i, :6] = 61
        f.voiced[[0, 2], i, 6:] = 63
        f.voiced[[0, 2], i - 1, -4:] = 61
        if not support:
            f.voiced[2, i - 1] = 63
        clock[k]['sourceStartSeconds'] += 0.085
        clock[k - 1]['sourceEndSeconds'] = clock[k]['sourceStartSeconds']
    out, times, _ = articulate(f, notes, clock, {}, None)
    if not support:
        assert (out, times) == (notes, clock)
    else:
        assert [(n['midi'], n['duration']) for n in out[:3]] == [(63, 1), (61, 0.25), (63, 0.25)]
        assert times[0]['sourceEndSeconds'] == times[1]['sourceStartSeconds'] < clock[1]['sourceStartSeconds']
        assert times[1]['sourceEndSeconds'] == times[2]['sourceStartSeconds']


@pytest.mark.parametrize('variant', ['scoop', 'settled', 'counterpoint', 'distinct', 'slide'])
def test_a_noisy_approach_in_repeated_diction_takes_the_arrival_without_losing_the_word(variant):
    f, notes, clock = single_voice(
        [
            (66 if variant != 'distinct' else 64, 0, 0.5),
            (66, 0.5, 0.5),
            (66, 1, 0.25),
            (63, 1.25, 0.25),
            (66, 1.5, 0.5),
        ]
    )
    if variant != 'settled':
        f.voiced[:2, 5] = [63] * 7 + [63.2, 63.8, 64.5, 65.1, 65.9, 66, 66.1]
    if variant == 'counterpoint':
        f.voiced[1, 5] = 63
    if variant == 'slide':
        notes[3]['slurTo'] = 'n-4'
    out, times, _ = articulate(f, notes, clock, {}, None)
    assert out[3]['midi'] == (66 if variant == 'scoop' else 63)
    assert times == clock


@pytest.mark.parametrize('shift', [0, 4])
def test_moving_semitone_midpoint_is_not_a_standalone_pitch(shift):
    f, notes, clock = single_voice([(68 + shift, 0, 0.5), (64 + shift, 0.5, 0.25), (61 + shift, 0.75, 0.75)])
    f.voiced[:2, 2] = np.array([65] * 6 + [64.5, 64.2, 63.6] + [63] * 5) + shift
    out, times, _ = articulate(f, notes, clock, {}, None)
    assert out[1]['midi'] == 63 + shift
    assert times == clock


@pytest.mark.parametrize('mode', ['steady', 'elastic'])
@pytest.mark.parametrize('change', ['quiet', 'attacked', 'nearby', 'pause', 'manual', 'slur'])
def test_a_single_vowel_split_into_a_pair_of_very_short_unisons(change, mode):
    f, ns, ts = single_voice([(60, 0, 0.5), (63, 0.5, 0.125), (63, 0.625, 0.125), (66, 0.75, 0.5)])
    f.activity[:2, 2] = 3
    f.novel[:2, 2] = 5
    if change == 'attacked':
        f.activity[:2, 2] = 20
        f.peak[:2, 2] = ts[2]['sourceStartSeconds']
    if change == 'pause':
        ts[1]['sourceEndSeconds'] -= 0.06
    if change == 'manual':
        ns[1]['origin'] = 'manual'
    if change == 'nearby':
        f.peak[1, 3] = ts[2]['sourceStartSeconds'] + 0.015
    if change == 'slur':
        ns[1]['slurTo'] = ns[2]['id']
    if mode == 'steady':
        out, times, _ = articulate(f, ns, ts, {}, None)
    else:
        out, times, _ = spell(f, ns, ts, {}, {}, {})
    if change == 'quiet':
        assert [n['duration'] for n in out] == [0.5, 0.25, 0.5]
        assert times[1]['sourceIds'] == ['n-1', 'n-2']
    else:
        assert (out, times) == (ns, ts)


@pytest.mark.parametrize('change', ['release', 'consonant', 'sung', 'other', 'pause'])
def test_one_decode_walks_up_into_a_voiceless_release(change):
    f, ns, ts = single_voice(
        [(66, 0, 0.5), (61, 0.5, 0.125), (62, 0.625, 0.125), (63, 0.75, 0.25), (68, 1, 0.5)]
    )
    f.events = [[], [dict(start=0.32, end=0.64, midiFloat=61 if change != 'other' else 63)], []]
    f.transients = np.zeros((2, 400))
    f.transients[:, 64] = 20
    f.activity[:2, 3] = 2
    f.voiced[:2, 2] = [61] * 8 + [62] * 6
    f.core[:2, 2] = 61
    f.voiced[:2, 3] = 0
    f.core[:2, 3] = 0
    if change == 'consonant':
        f.transients[0, 79] = 21
    if change == 'sung':
        f.voiced[:2, 3] = 63
    if change == 'pause':
        ts[2]['sourceEndSeconds'] -= 0.05
    out, times, report = spell(f, ns, ts, {}, {}, {})
    if change == 'release':
        assert [(n['midi'], n['duration']) for n in out] == [(66, 0.5), (61, 0.5), (68, 0.5)]
        assert times[1]['sourceIds'] == ['n-1', 'n-2', 'n-3']
        assert times[1]['sourceEndSeconds'] == ts[3]['sourceEndSeconds']
        assert report['moves'][0]['kind'] == 'unvoiced-release'
    else:
        assert len(out) > 3


@pytest.mark.parametrize('change', ['turn', 'new-syllable', 'gap', 'unrelated', 'other-register'])
@pytest.mark.parametrize('mode', ['elastic', 'steady'])
def test_a_fast_turn_can_share_a_vowel_without_erasing_either_pitch(change, mode):
    f, ns, ts = single_voice([(60, 0, 0.5), (65, 0.5, 0.125), (67, 0.625, 0.125), (63, 0.75, 0.5)])
    f.events = [
        [],
        [
            dict(
                start=0.32,
                end=0.48 if change != 'unrelated' else 0.40,
                midiFloat=79 if change == 'other-register' else 67,
            )
        ],
        [],
    ]
    f.transients = np.zeros((2, 400))
    f.transients[:, 64] = 22
    f.voiced[:2, 2] = [65] * 6 + [67] * 8
    if change == 'new-syllable':
        f.transients[1, 81] = 18
    if change == 'gap':
        ts[1]['sourceEndSeconds'] -= 0.045
    if mode == 'steady':
        out, times, _ = articulate(f, ns, ts, {}, None)
    else:
        out, times, _ = spell(f, ns, ts, {}, {}, {})
    assert out[1].get('slurTo') == ('n-2' if change == 'turn' else None)
    assert 'slurTo' not in ns[1]
    assert [n['midi'] for n in out] == [60, 65, 67, 63]
    assert times == ts


@pytest.mark.parametrize('case', ['slides', 'held', 'linked', 'no voice', 'protected'])
def test_separated_low_glides_need_two_unsettled_voices_to_count_as_spoken(case):
    f, ns, ts = single_voice([(50, 0, .25), (51, 1, .25)] + [(62+i%2, 3+i, .5) for i in range(20)])
    for i in [0, 4]:
        f.voiced[:2, i] = np.linspace(54, 48, 14)
    report = {}
    if case == 'held':
        f.voiced[0, 4, :9] = 51
    if case == 'no voice':
        f.voiced[1, 4] = 0
    if case == 'linked':
        ns[0]['slurTo'] = ns[1]['id']
    if case == 'protected':
        report['phraseRecovery'] = {'events': [{'noteId': ns[0]['id']}]}
    out, times, _ = articulate(f, ns, ts, report, ([], []))
    expected = [dict(n, vocalDelivery='spoken') for n in ns[:2]] if case == 'slides' else ns[:2]
    assert out[:2] == expected and times[:2] == ts[:2]
    assert all('vocalDelivery' not in n for n in ns)


def test_stressed_vowel_rescues_pitch_but_keeps_its_measured_gate():
    f, ns, ts = single_voice([(62, 0, .5), (62, .5, .5), (64, 1, .5)])
    f.voiced[:2, 3] = 64
    f.core[:2, 3] = 64
    f.curve[:2, 3, 1] = 8
    f.activity[:2, 2] = 4
    out, times, _ = articulate(f, ns, ts, {}, ([], []))
    assert out == [ns[0], dict(ns[1], midi=64), ns[2]] and times == ts
    f.core[1, 3] = 62
    out, times, _ = articulate(f, ns, ts, {}, ([], []))
    assert (out, times) == (ns, ts)


@pytest.mark.parametrize('issue', ['', 'different vowel', 'breath', 'consonant', 'lower voice',
                                   'silence', 'pitch drift', 'same pulse', 'linked', 'continuous text'])
def test_closing_diphthong_protects_reattacks_and_retains_the_written_release(issue):
    from server.vocal_grid import BAND_EDGES, FPS

    line = [(60, .5, .5), (60, 1, .5), (64, 2, 1)]
    if issue == 'same pulse':
        line = [(60, i/2, .5) for i in range(4)] + [(64, 3, 1)]
    if issue == 'continuous text':
        line[-1] = (64, 1.5, 1)
    f, notes, clock = single_voice(line)
    i = round(4*notes[-2]['start'])
    f.transients = np.zeros((3, round(FPS * f.t[-1])))
    f.vowel = -5 * np.ones((3, len(f.t), len(BAND_EDGES)-2))
    bins = BAND_EDGES[1:-1]
    f.vowel[:, :, np.argmin(abs(bins-262))] = 0
    second = np.argmin(abs(bins-524))
    f.vowel[:2, i-1:i+2, second] = [1.2, -.4, -2.1]
    f.activity[:2, i] = 5
    f.novel[:2, i] = 8
    if issue == 'different vowel':
        f.vowel[0, i+1, second] = .5
    if issue == 'breath':
        clock[-3]['sourceEndSeconds'] -= .03
    if issue == 'consonant':
        f.transients[1, round(FPS*f.t[i])] = 8
    if issue == 'lower voice':
        f.core[1, i+1] = 48
    if issue == 'silence':
        f.voiced[1, i, 0] = 0
    if issue == 'pitch drift':
        f.voiced[0, i, 1:3] = 61
    if issue == 'linked':
        notes[0]['slurTo'] = notes[1]['id']
    out, times, audit = articulate(f, notes, clock, {}, ([], []))
    if issue:
        assert (out, times) == (notes, clock)
    else:
        assert out == [dict(notes[0], duration=1), notes[-1]]
        assert times[0]['sourceIds'] == ['n-0', 'n-1']
        assert times[0]['sourceEndSeconds'] == clock[1]['sourceEndSeconds']
        assert audit['moves'][0]['times'] == clock[:2]


@pytest.mark.parametrize('offset, direction', [(0, 1), (7, -1), (-5, 1)])
@pytest.mark.parametrize('cue', ['vowel', 'new-attack', 'consonant', 'break', 'step', 'late', 'stable'])
def test_landing_a_scoop_does_not_invent_a_second_word(offset, direction, cue):
    from server.sung_phrasing import _inside

    m = 62 + offset
    prev = m - 3 * direction
    f, notes, times = single_voice(
        [(prev, 0, 0.25), (prev, 0.25, 0.25), (m, 0.5, 0.5), (m, 1, 0.25)]
    )
    j = 3
    f.activity[:2, j] = 6
    f.rawix[:2, j] = -1
    f.transients = np.zeros((3, 400))
    f.voiced[:2, j - 1, -8:] = m + direction * np.linspace(-2.4, 0.2, 8)
    if cue == 'new-attack':
        f.rawix[1, j] = 2
    elif cue == 'consonant':
        f.transients[0, round(200 * f.t[j])] = 12
    elif cue == 'break':
        f.voiced[1, j - 1, -4] = 0
    elif cue == 'step':
        f.voiced[1, j - 1, -8:] = [prev] * 4 + [m] * 4
    elif cue == 'late':
        f.voiced[0, j - 1, -8:] = m + direction * np.linspace(-3, -1, 8)
    elif cue == 'stable':
        f.voiced[:2, j - 1, -8:] = m
    moves = []
    out, clock = _inside(f, notes, times, set(), moves)
    if cue == 'vowel':
        assert out == notes and clock == times and not moves
    else:
        assert len(out) == len(clock) == len(notes) + 1
        assert out[3]['start'] == 0.75 and out[3]['midi'] == m
        assert clock[3]['onsetEvidence'] == 'spectral'


def test_soft_interior_consonants_keep_the_pulse_of_a_fast_repeated_word_run():
    f, notes, clock = single_voice([(62, 1 + i / 4, .25) for i in range(5)] + [(64, 2.25, .5)])
    f.activity[:2, 5:9] = 3
    f.novel[:2, 5:9] = 2
    f.raw[:2, 4:9] = 62
    f.raw[1, 5] = 0  # only the full vocal captured this syllable
    out, times, _ = articulate(f, notes, clock, {}, None)
    assert (out, times) == (notes, clock)
    f.raw[:] = 0
    assert len(articulate(f, notes, clock, {}, None)[0]) < len(notes)


def test_only_the_end_of_a_scooped_note_has_settled_on_the_decoded_pitch():
    f, notes, clock = single_voice([(60, 0, .5), (62, .5, .5), (60, 1, .5), (60, 1.5, .5)])
    f.core[:2, 2] = 60
    f.voiced[:2, 2] = 60
    f.raw[:2, 2] = [60, 62]
    out, _, _ = articulate(f, notes, clock, {}, None)
    assert out[1]['midi'] == 62
    f.core[:2, 3] = 60
    f.voiced[:2, 3] = 60
    assert articulate(f, notes, clock, {}, None)[0][1]['midi'] == 60


@pytest.mark.parametrize('cue', ['scoop', 'separate', 'silence', 'overlap', 'authored'])
def test_connected_scoop_starts_at_the_consonant_and_preserves_both_sources(cue):
    f, ns, ts = single_voice([(59, 0, .5), (59, .5, .25), (61, .75, .25), (64, 1, .5)])
    f.raw[:2, 2:4] = [[59, 61], [61, 0]]
    f.activity[:2, 3] = 4
    report = {}
    if cue == 'separate':
        f.raw[1, 3] = 61
    if cue == 'silence':
        ts[1]['sourceEndSeconds'] -= .095
    if cue == 'overlap':
        report = {'phraseRecovery': {'events': [{'noteId': ns[2]['id'], 'pairedAttack': True}]}}
    if cue == 'authored':
        ns[1]['slurTo'] = ns[2]['id']
    out, clock, _ = articulate(f, ns, ts, report, None)
    if cue != 'scoop':
        assert (out, clock) == (ns, ts)
        return
    assert out == [ns[0], dict(ns[1], duration=.5, midi=61), ns[3]]
    assert clock[1]['sourceIds'] == ['n-1', 'n-2']
    assert clock[1]['sourceStartSeconds'] == ts[1]['sourceStartSeconds']
    assert clock[1]['sourceEndSeconds'] == ts[2]['sourceEndSeconds']


def test_corroborated_step_inside_a_dotted_note_with_a_soft_consonant():
    f, ns, ts = single_voice([(60, 0, .25), (64, .25, .75), (64, 1, .5)])
    f.raw[:2, 1:3] = [62, 64]
    f.core[:2, 1] = f.voiced[:2, 1] = 62
    f.activity[:2, 2] = 5.5
    ts[1]['sourceIds'] = ['game-1', 'game-2']
    out, clock, _ = articulate(f, ns, ts, {}, None)
    assert [(n['midi'], n['duration']) for n in out] == [(60, .25), (62, .25), (64, .5), (64, .5)]
    assert [t['sourceIds'] for t in clock[1:3]] == [['game-1'], ['game-2']]
    f.novel[:2, 2] = 0
    assert articulate(f, ns, ts, {}, None)[:2] == (ns, ts)


def test_subdivision_does_not_inherit_the_next_notes_center():
    f, ns, ts = single_voice([(60, 0, .375), (62, .375, .125), (64, .5, .5), (64, 1, .5)])
    f.raw[:2, 2] = 64
    assert articulate(f, ns, ts, {}, None)[0][1]['midi'] == 62


@pytest.mark.parametrize('shape', ['after-breath', 'steps', 'weak', 'slide'])
def test_internal_turn_keeps_one_source_id_only_when_both_plateaus_are_audible(shape):
    steps = shape == 'steps'
    start = .25 if steps else 2
    f, ns, ts = single_voice([(61, 0, .25), (65, start, .75), (65 if steps else 67, start + .75, .5)])
    i = int(start * 4)
    f.raw[:2, i] = 65
    f.core[:2, i] = f.voiced[:2, i] = 63 if steps else 64
    if shape == 'weak':
        f.activity[:2, i + 1] = 1
    if shape == 'slide':
        f.voiced[1, i, 2:] = 65
    out, clock, _ = articulate(f, ns, ts, {}, None)
    if shape in ('weak', 'slide'):
        assert (out, clock) == (ns, ts)
        return
    assert [n['midi'] for n in out] == [61, 63 if steps else 64, 65, ns[-1]['midi']]
    assert clock[1]['sourceIds'] == clock[2]['sourceIds'] == ['n-1']
    assert clock[1]['sourceEndSeconds'] == clock[2]['sourceStartSeconds']
    assert out[1]['duration'] + out[2]['duration'] == ns[1]['duration']


@pytest.mark.parametrize('gate', ['slide', 'release', 'syllable', 'rest'])
def test_short_repeated_tail_before_a_new_pitch_is_not_always_a_new_word(gate):
    f, ns, ts = single_voice([(63, 0, .25), (61, .25, .5), (61, .75, .25), (63, 1, .5)])
    f.raw[:2, [1, 3, 4]] = [61, 61, 63]
    if gate in ('slide', 'rest'):
        f.voiced[:2, 3, -5:] = [61.2, 61.5, 62, 62.5, 63]
        f.activity[:2, 4] = 4
    if gate == 'release':
        f.voiced[:2, 3, -6:] = 0
    if gate == 'rest':
        ts[1]['sourceEndSeconds'] -= .1
    out, clock, _ = articulate(f, ns, ts, {}, None)
    if gate in ('syllable', 'rest'):
        assert (out, clock) == (ns, ts)
        return
    assert out == [ns[0], dict(ns[1], duration=.75), ns[3]]
    assert clock[1]['sourceIds'] == ['n-1', 'n-2']


def test_quiet_repeated_attacks_after_a_breath_need_two_decoder_onsets():
    f, ns, ts = single_voice([(64, 0, .5), (62, 1, .5), (62, 1.5, .5), (64, 2, .5)])
    f.raw[:2, [4, 6, 8]] = [62, 62, 64]
    f.activity[:2, 6] = 3
    f.novel[:2, 6] = 2
    assert articulate(f, ns, ts, {}, None)[:2] == (ns, ts)
    f.raw[1, 6] = 0
    assert len(articulate(f, ns, ts, {}, None)[0]) == 3


def test_a_quiet_cell_inside_an_articulated_run_has_both_pitch_and_a_new_vowel():
    f, ns, ts = single_voice([(64, 0, .25), (64, .25, .25), (64, .5, .25),
                              (64, .75, .5), (66, 1.25, .25), (66, 1.5, .25)])
    f.raw[:2, :4] = 64
    f.novel[:2, 4] = 4
    f.activity[:2, 4] = 2
    out, clock, _ = articulate(f, ns, ts, {}, None)
    assert len(out) == 7 and out[4]['start'] == 1
    assert clock[4]['sourceStartSeconds'] == clock[3]['sourceEndSeconds']
    f.novel[1, 4] = 0
    assert articulate(f, ns, ts, {}, None)[:2] == (ns, ts)


def test_ornament_is_not_tuned_to_the_slot_before_it_started():
    f, ns, ts = single_voice([(60, 0, .625), (61, .625, .125), (60, .75, .25), (62, 1, .5)])
    f.core[:2, 2] = 60
    f.raw[:2, 2] = 60
    f.voiced[:2, 2, -6:] = 61
    out, _, _ = articulate(f, ns, ts, {}, None)
    assert out[1]['midi'] == 61


@pytest.mark.parametrize('cue', ['settled', 'single-track', 'silence', 'short', 'held'])
def test_decoder_release_can_extend_beyond_a_shortened_printed_note(cue):
    f, ns, ts = single_voice([(61, 0, .5), (64, .5, .5), (69, 1.5, .5)])
    f.voiced[:2, 4] = f.core[:2, 4] = 62
    ts[1]['sourceEndSeconds'] = ts[2]['sourceStartSeconds']
    if cue == 'single-track':
        f.voiced[0, 4] = 0
    if cue == 'silence':
        f.core[:2, 4] = 0
    if cue == 'short':
        ts[1]['sourceEndSeconds'] = f.t[4] + .04
    if cue == 'held':
        f.voiced[:2, 4] = f.core[:2, 4] = 64
    out, clock, _ = articulate(f, ns, ts, {}, None)
    if cue != 'settled':
        assert (out, clock) == (ns, ts)
        return
    assert [n['midi'] for n in out] == [61, 64, 62, 69]
    assert out[2]['start'] == 1 and out[2]['duration'] == .25
    assert clock[1]['sourceEndSeconds'] == clock[2]['sourceStartSeconds']
    assert clock[2]['sourceEndSeconds'] == ts[1]['sourceEndSeconds']


def test_an_independent_gate_longer_than_the_written_pickup_survives_a_louder_repeat():
    f, ns, ts = single_voice([(64, 0, .25), (62, .25, .25), (62, .5, .5), (67, 1, .5)])
    f.raw[:2, 1:3] = 62
    f.activity[:2, 1] = 5
    f.curve[:2, 2, 1] = 9
    ts[1]['sourceStartSeconds'] = .08
    ts[0]['sourceEndSeconds'] = .08
    assert articulate(f, ns, ts, {}, None)[:2] == (ns, ts)
    ts[1]['sourceStartSeconds'] = .16
    ts[0]['sourceEndSeconds'] = .16
    assert len(articulate(f, ns, ts, {}, None)[0]) == 3


@pytest.mark.parametrize('cue', ['sustain', 'consonant', 'vowel', 'new-pitch', 'continuous'])
def test_quiet_retrigger_before_the_actual_release_keeps_the_next_attack(cue):
    f, ns, ts = single_voice([(65, 0, .25), (62, .25, .25), (62, .5, .5), (62, 1, .5)])
    f.raw[:2, [1, 2, 4]] = 62
    f.activity[:2, 2:4] = 3
    f.novel[:2, 2:4] = [7, 3]
    f.voiced[:2, 3, 5:10] = 0
    if cue == 'consonant':
        f.activity[1, 2] = 10
    elif cue == 'vowel':
        f.novel[1, 2] = 12
    elif cue == 'new-pitch':
        f.voiced[0, 2, -4:] = 64
    elif cue == 'continuous':
        f.voiced[:2, 3] = 62
    out, clock, _ = articulate(f, ns, ts, {}, None)
    if cue == 'sustain':
        assert out == [ns[0], dict(ns[1], duration=.75), ns[3]]
        assert clock[1]['sourceIds'] == ['n-1', 'n-2']
        assert clock[2] == ts[3]
    else:
        assert (out, clock) == (ns, ts)


@pytest.mark.parametrize('cue', ['decay', 'singer', 'attack', 'response', 'protected', 'missing', 'no-breath'])
def test_a_backing_tail_does_not_fill_the_breath_before_the_next_lead_phrase(cue):
    f, ns, ts = single_voice([(62, 0, .5), (66, .5, .5), (66, 1, .5), (69, 1.5, .5)])
    f.core[2, 2:6] = 66
    f.raw[0, 2] = f.raw[2, 1] = 66
    f.raw[1, 6] = 69
    f.core[1, 2:6] = [62, 0, 0, 0]
    f.voiced[1, 2:6] = 0
    f.activity[:2, 2:6] = 3
    report = {}
    if cue == 'singer':
        f.raw[1, 4] = 66
    if cue == 'attack':
        f.activity[0, 2] = 12
    if cue == 'response':
        f.core[1, 2] = 0
    if cue == 'protected':
        report['phraseRecovery'] = {'events': [{'noteId': ns[1]['id']}]}
    if cue == 'missing':
        f.core[2, 2:6] = 0
    if cue == 'no-breath':
        f.voiced[1, 2:6] = 66
    out, clock, proof = articulate(f, ns, ts, report, None)
    if cue == 'decay':
        assert out == [ns[0], ns[3]]
        assert clock == [ts[0], ts[3]]
        assert proof['moves'][-1]['times'] == ts[1:3]
    else:
        assert (out, clock) == (ns, ts)


@pytest.mark.parametrize('cue', ['carry', 'consonant', 'different', 'single', 'breath'])
def test_a_slide_still_on_the_previous_vowel_places_the_new_pitch_at_its_landing(cue):
    f, ns, ts = single_voice([(62, 0, .5), (62, .5, .25), (64, .75, .5), (67, 1.5, .5)])
    ns[1]['slurTo'] = ns[2]['id'] = ts[2]['noteId'] = 'n-1-turn'
    ts[2]['sourceIds'] = ['n-1']
    f.raw[0, 2] = f.raw[1, 3] = 64
    f.raw[1, 2] = 62
    f.activity[:2, 2] = 4
    if cue == 'consonant':
        f.activity[1, 2] = 14
    elif cue == 'different':
        f.core[0, 2] = 64
    elif cue == 'single':
        f.raw[1, 3] = 0
    elif cue == 'breath':
        ts[0]['sourceEndSeconds'] -= .1
    out, clock, _ = articulate(f, ns, ts, {}, None)
    assert len(out) == 3
    assert [n['midi'] for n in out] == [62, 64, 67]
    if cue == 'carry':
        assert out[0]['duration'] == out[1]['start'] == .75
        assert clock[0]['sourceEndSeconds'] == clock[1]['sourceStartSeconds'] == ts[2]['sourceStartSeconds']
        assert clock[1]['sourceIds'] == ts[2]['sourceIds']
    else:
        assert out[0]['duration'] == out[1]['start'] == .5
