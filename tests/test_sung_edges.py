"""Sung syllables need their own clock and evidence, independent of score references."""

from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest

from server import sung_edges as edges
from server.storage import Cancelled, atomic_json
from server.sung_phrasing import _plain_take


def voice(*line):
    step = 0.20
    t = np.arange(80) * step
    values = np.zeros((3, len(t)))
    field = SimpleNamespace(
        t=t,
        step=step,
        shift=0,
        peak=np.tile(t, (3, 1)),
        core=values.copy(),
        activity=values + 10,
        novel=values + 10,
        voiced=np.zeros((*values.shape, 20)),
        events=[[], [], []],
    )
    notes, rows = [], []
    for index, (m, start, duration) in enumerate(line):
        key = f'e-{index}'
        notes.append(dict(midi=m, start=start, duration=duration, id=key, origin='transcribed', velocity=0.8))
        a, b = start * 4 * step, (start + duration) * 4 * step
        rows.append(
            dict(
                noteId=key,
                sourceIds=[str(index)],
                wordId=None,
                fallback=False,
                sourceStartSeconds=a,
                sourceEndSeconds=b,
                scoreStartSeconds=a,
                scoreEndSeconds=b,
            )
        )
        slots = slice(round(4 * start), round(4 * (start + duration)))
        field.core[:2, slots] = m
        field.voiced[:2, slots] = m
    return field, notes, rows


@pytest.mark.parametrize('entry', ['echo', 'no-edge', 'locked', 'with-edge', 'other-singer'])
def test_measured_boundary_after_breath(entry):
    f, n, rows = voice((52, 0, 0.5), (57, 1, 1), (56, 2, 0.25))
    rows[1]['sourceIds'] = ['b', 'c']
    f.events[0] = [dict(start=0.8, end=1.21, midi=57), dict(start=1.21, end=1.6, midi=57)]
    f.events[1] = deepcopy(f.events[0])
    if entry == 'echo':
        f.events[1] = []
    if entry == 'other-singer':
        f.events[1][1]['midi'] = 64
    locked = {n[1]['id']} if entry == 'locked' else set()
    curve = (np.array([0.8, 1.22, 1.57]), np.array([0.4, 0 if entry == 'no-edge' else 0.072, 0.28]))
    before = deepcopy((n, rows))
    after, timing = edges.recover(f, n, rows, locked, [], curve)
    assert before == (n, rows)
    assert _plain_take(f, after, timing)
    if entry == 'with-edge':
        assert [r['duration'] for r in after] == [0.5, 0.5, 0.5, 0.25]
        assert timing[1]['sourceEndSeconds'] == timing[2]['sourceStartSeconds'] == 1.22
        assert timing[1]['scoreEndSeconds'] == timing[2]['scoreStartSeconds'] == pytest.approx(1.20)
    else:
        assert (after, timing) == before


def test_keep_a_step_within_a_vowel_but_not_a_brief_glide():
    f, n, c = voice((61, 0.5, 1.5))
    f.core[:2, 4:8] = 63
    f.voiced[:2, 4:8] = 63
    after, clocks = edges.held_landings(f, n, c, set(), [])
    assert _plain_take(f, after, clocks)
    assert after[0]['slurTo'] == after[1]['id'] and after[1]['midi'] == 63
    assert len(edges.held_landings(f, n, c, {n[0]['id']}, [])[0]) == 1
    f.voiced[1, 4:8] = 61
    assert edges.held_landings(f, n, c, set(), []) == (n, c)


@pytest.mark.parametrize('repeat,sustained', [(False, True), (True, False), (True, True)])
def test_a_single_octave_outlier_cannot_decide_the_register(repeat, sustained):
    gesture = [(55, 0, 0.25), (54, 0.25, 0.25), (61, 0.5, 1.5)]
    f, n, c = voice(*gesture, *[(m, start + 4, d) for m, start, d in gesture])
    for j in [1, 17] if repeat else [1]:
        f.voiced[:2, j] = np.linspace(54, 64, 20) if sustained else [54] * 18 + [64, 54]
    out = edges.lift_turns(f, n, c, set(), {4}, [])
    assert [q['midi'] for q in out[1::3]] == ([64, 64] if repeat and sustained else [54, 54])


@pytest.mark.parametrize('attack,joined', [(True, False), (False, True)])
def test_inner_unison_in_a_continuous_run(attack, joined):
    f, n, c = voice((68, 0, 0.25), (66, 0.25, 0.25), (66, 0.5, 0.25), (65, 0.75, 0.5))
    f.activity[:2, 2] = 3
    f.novel[:2, 2] = 4
    out, times = edges.connect(f, n, c, set(), [], lambda *_: not attack)
    assert _plain_take(f, out, times)
    assert len(out) == (3 if joined else 4)
    if joined:
        assert times[1]['sourceIds'] == ['1', '2']


def test_boundary_rejects_foreign_stem_missing_model_and_honors_cancel(tmp_path, monkeypatch):
    (tmp_path / 'game').mkdir()
    atomic_json(tmp_path / 'game/raw.json', {})
    monkeypatch.setattr(edges.game, 'runtime_health', lambda: {'lyricsReady': False})
    assert edges.measure_boundary(tmp_path, 'v', lambda: None)[0] is None
    monkeypatch.setattr(edges.game, 'runtime_health', lambda: {'lyricsReady': True})
    monkeypatch.setattr(edges, 'chunk_windows', lambda _: [[0, 1]])

    def stub(cmd, *_):
        path = tmp_path / 'game/phrasing/edges.json'
        atomic_json(path, dict(audioSha256='other', referenceNotesUsed=False))

    monkeypatch.setattr(edges.game, 'run_helper', stub)
    assert edges.measure_boundary(tmp_path, 'v', lambda: None) == (None, 'source-mismatch')

    def cancel():
        raise Cancelled

    with pytest.raises(Cancelled):
        edges.measure_boundary(tmp_path, 'v', cancel)


def test_only_real_contiguous_vowels_can_restore_an_inner_repeated_syllable():
    from server.sung_returns import resolve

    f, notes, c = voice((65, 0, 0.5), (61, 0.5, 0.5), (63, 1, 1.5))
    curve = (np.array([0.6, 1.0]), np.array([0.11, 0.08]))
    out, t, dec = resolve(f, notes, c, curve, [])
    assert [q['midi'] for q in out] == [65, 61, 61, 63, 63] and len(dec) == 2
    assert _plain_take(f, out, t)
    assert resolve(f, notes, c, (curve[0], np.array([0.1, 0.002])), [])[:2] == (notes, c)
    f.novel[1, 3] = 1.0
    assert resolve(f, notes, c, curve, [])[:2] == (notes, c)


@pytest.mark.parametrize('protected', ['tieTo', 'slurTo', 'locked', 'wordId', 'lyric', 'spoken'])
def test_never_split_a_manual_or_anchored_vowel(protected):
    from server.sung_returns import resolve

    f, notes, c = voice((64, 0, 0.5), (61, 0.5, 0.5), (63, 1, 1.5))
    curve = (np.array([0.6, 1.0]), np.array([0.10, 0.10]))
    if protected == 'wordId':
        c[1]['wordId'] = 'x'
    elif protected == 'spoken':
        notes[1]['vocalDelivery'] = 'spoken'
    else:
        notes[1][protected] = notes[2]['id']
    assert resolve(f, notes, c, curve, [])[:2] == (notes, c)


def test_correct_a_swallowed_answer_only_if_the_solo_has_released():
    from server.sung_answers import _restore

    f, n, clock = voice((58, 1, 1), (62, 2, 0.5))
    slots = [4, 6, 8]
    events = [
        dict(start=0.80, end=1.2, source='backing-2', midi=58),
        dict(start=1.2, end=1.60, source='backing-3', midi=60),
        dict(start=1.60, end=2, source='backing-4', midi=62),
    ]
    revised, times, receipt = _restore(f, n, clock, slots, events, set())
    assert [x['midi'] for x in revised] == [58, 60, 62]
    assert _plain_take(f, revised, times) and receipt['before'] == n
    assert times[1]['sourceIds'] == ['backing-3'] and times[0]['sourceEndSeconds'] == 1.2
    assert _restore(f, n, clock, slots, events, {n[1]['id']}) is None
    f.events[1] = [dict(start=1.26, end=1.51, midi=65)]
    assert _restore(f, n, clock, slots, events, set()) is None


def test_a_quiet_held_voice_or_competing_lead_vetoes_the_answer(tmp_path):
    from server.sung_answers import _sung_shape, _vocal_evidence
    import soundfile as sf

    f, n, c = voice((54, 1, 0.5), (56, 1.5, 0.5), (57, 2, 0.5), (54, 5, 0.5), (56, 5.5, 0.5), (57, 6, 0.5))
    f.raw = f.core.copy()
    peers = [([4, 6, 8], None), ([20, 22, 24], None)]
    assert _sung_shape(f, peers)[0] == (54, 56, 57)
    f.raw[1, 22] += 2
    assert _sung_shape(f, peers) == (None, None)
    f.events[2] = [dict(start=0.8, end=1.17, midi=54)]
    t = np.arange(32000) / 16000
    hz = 440 * 2 ** ((54 - 69) / 12)
    wave = 0.1 * (
        np.sin(2 * np.pi * hz * t) + 0.4 * np.sin(4 * np.pi * hz * t) + 0.2 * np.sin(6 * np.pi * hz * t)
    )
    sf.write(tmp_path / 'a.wav', wave, 16000)
    sf.write(tmp_path / 'b.wav', wave * 0, 16000)
    with sf.SoundFile(tmp_path / 'a.wav') as a, sf.SoundFile(tmp_path / 'b.wav') as b:
        assert _vocal_evidence(f, [4], [0], [54], a, a)
        assert not _vocal_evidence(f, [4], [0], [54], a, b)
        assert not _vocal_evidence(f, [4], [0], [62], a, a)


def test_independent_lead_only_and_no_reference_reuse():
    from server.sung_returns import review

    for edits, path in ((0, 'joint'), (1, 'foreground')):
        assert (
            review(
                None,
                [{}],
                [{}],
                {},
                True,
                True,
                dict(
                    syllables=dict(path=path, status='measured'),
                    manualNoteEdits=edits,
                    referenceNotesUsed=False,
                ),
                {},
                None,
            )
            is None
        )


def _decode(*line):
    f, notes, rows = voice(*line)
    f.raw = np.zeros_like(f.activity)
    f.rawix = np.full_like(f.raw, -1, int)
    f.lag = np.zeros_like(f.raw)
    return f, notes, rows


@pytest.mark.parametrize('p, step', [(59, 4), (67, -3), (73, 5)])
def test_short_aspirate_before_two_equal_attacks_preserves_all_syllables(p, step):
    from server.voice_landings import resolve as land

    f, n, r = _decode((p - step, 1, 0.25), (p, 1.25, 0.25), (p, 1.5, 0.5))
    r[0].update(onsetEvidence='spectral', sourceEndSeconds=0.92)
    f.voiced[:2, 4, 3:17] = 0
    f.voiced[:2, 4, -3:] = [p - 1.2, p - 1, p - 0.6]
    f.raw[:2, 5:7] = p
    original = deepcopy(n)
    got, timing, changed = land(f, n, r, None)
    assert [k['midi'] for k in got] == [p, p, p] and timing == r
    assert n == original and changed[0]['notes'] == n[:1]
    f.raw[1, 6] = p + 1
    assert land(f, n, r, None) == (n, r, [])
    f.raw[1, 6] = p
    f.voiced[1, 4, 0:8] = p - step
    assert land(f, n, r, None) == (n, r, [])


@pytest.mark.parametrize('p,sign', [(57, -1), (64, 1), (72, -1)])
def test_arrival_requires_a_sustained_plateau_of_the_separated_singer(p, sign):
    from server.voice_landings import resolve as land

    f, n, r = _decode((p + sign, 1, 0.5))
    f.events[0] = [dict(start=0.8, end=1.2, midiFloat=p + 0.71 * sign)]
    f.events[1] = [dict(start=1.01, end=1.2, midiFloat=p - 0.1 * sign)]
    f.rawix[0, 4] = f.rawix[1, 5] = 0
    f.voiced[:2, 4] = np.linspace(p + 4 * sign, p + 1.6 * sign, 20)
    f.voiced[:2, 5] = p + 0.15
    out, rows, moves = land(f, n, r, None)
    assert out[0]['midi'] == p and rows == r and moves[0]['kind'] == 'slide-target'
    f.voiced[0, 5] = p + sign
    assert not land(f, n, r, None)[-1]
    f.voiced[0, 5] = p
    f.voiced[1, 4] = 0
    assert not land(f, n, r, None)[-1]


def test_a_fading_tail_preserves_the_source_ids_and_cannot_erase_a_second_consonant():
    from server.voice_landings import resolve as land

    f, n, r = _decode((67, 0.5, 0.5), (65, 1, 0.25))
    r[1]['sourceEndSeconds'] = 0.95
    f.events[0] = [dict(start=0.8, end=0.95, midiFloat=65)]
    f.raw[0, 4] = 65
    f.rawix[0, 4] = 0
    f.activity[:2, 4] = 3
    f.voiced[:2, 4] = [65.6, 65.2, 65, 65, 64.9, 64.8, 64.1] + [0] * 13
    curve = (np.array([0.79, 0.8, 0.81]), np.array([0.02, 0.01, 0.01]))
    out, clock, moves = land(f, n, r, curve)
    assert len(out) == 1 and out[0]['duration'] == 0.75 and clock[0]['sourceIds'] == ['0', '1']
    assert clock[0]['sourceEndSeconds'] == 0.95 and moves[0]['notes'] == n
    assert not land(f, n, r, None)[-1]
    curve[1][1] = 0.09
    assert not land(f, n, r, curve)[-1]
    curve[1][1] = 0.01
    f.rawix[1, 4] = 2
    assert not land(f, n, r, curve)[-1]
    f.rawix[1, 4] = -1
    f.voiced[1, 4] = 65
    assert not land(f, n, r, curve)[-1]
    f.voiced[1, 4] = f.voiced[0, 4]
    for protected in [
        {'lyric': 'ta'},
        {'slurTo': 'z'},
        {'locked': True},
        {'origin': 'manual'},
        {'vocalDelivery': 'spoken'},
    ]:
        assert not land(f, [n[0], dict(n[1], **protected)], r, curve)[-1]


def _scoop(p, sign):
    from server.vocal_grid import FPS

    f, notes, rows = _decode((p, 1, 0.5), (p + sign, 1.5, 0.5))
    rows[0].update(sourceEndSeconds=1.30)
    rows[1].update(sourceStartSeconds=1.30)
    for stream, at, pitch in zip(f.events, (1.30, 1.40), (p + sign * 0.7, p)):
        stream.extend([dict(start=0.8, end=at, midiFloat=p), dict(start=at, end=1.6, midiFloat=pitch)])
    f.transients = np.zeros((3, 2 * FPS))
    f.transients[:2, round(1.39 * FPS)] = 10
    mid = np.full(200, float(p))
    mid[139:143] += sign * 0.85
    contour = dict(time=np.arange(200) / 100, f0=440 * 2 ** ((mid - 69) / 12), activation=np.ones(200))
    return f, notes, rows, [contour, deepcopy(contour)]


@pytest.mark.parametrize('p, sign', [(56, 1), (71, -1), (64, 1)])
def test_repeated_vowel_keeps_two_attacks_and_the_raw_clock(p, sign):
    from server.voice_landings import reattacks

    f, n, r, tracks = _scoop(p, sign)
    original = deepcopy((n, r, f.events))
    after, timing, moves = reattacks(f, n, r, tracks)
    assert (n, r, f.events) == original
    assert after == [dict(n[0], duration=0.75), dict(n[1], start=1.75, duration=0.25, midi=p)]
    assert timing == [dict(r[0], scoreEndSeconds=f.t[7]), dict(r[1], scoreStartSeconds=f.t[7])]
    assert moves[0]['kind'] == 'scooped-repeat' and moves[0]['notes'] == n and moves[0]['times'] == r
    assert moves[0]['foregroundAttack'] == 1.4
    assert _plain_take(f, after, timing)
    assert reattacks(f, after, timing, tracks) == (after, timing, [])


@pytest.mark.parametrize(
    'guard',
    [
        'real-step',
        'no-vowel',
        'no-attack',
        'different-release',
        'locked',
        'word',
        'slur',
        'spoken',
        'no-foreground',
        'different-pitch',
        'spectral',
        'no-frames',
        'short',
        'stale',
    ],
)
def test_keep_neighbour_when_a_repeat_is_not_corroborated(guard):
    from server.voice_landings import reattacks

    f, n, r, tracks = _scoop(64, 1)
    if guard == 'real-step':
        tracks[0]['f0'][139:146] = 440 * 2 ** (-4 / 12)
    if guard == 'no-vowel':
        tracks[1]['activation'][143:160] = 0.1
    if guard == 'no-attack':
        f.transients[0] = 0
    if guard == 'different-release':
        f.events[1][-1]['end'] = 1.5
    if guard == 'locked':
        n[0]['locked'] = True
    if guard == 'word':
        n[1]['lyric'] = 'wa'
    if guard == 'slur':
        n[0]['slurTo'] = n[1]['id']
    if guard == 'spoken':
        n[1]['vocalDelivery'] = 'spoken'
    if guard == 'no-foreground':
        f.events[1] = []
    if guard == 'different-pitch':
        f.events[1][-1]['midiFloat'] = 65
    if guard == 'spectral':
        r[1]['onsetEvidence'] = 'spectral'
    if guard == 'no-frames':
        tracks.pop()
    if guard == 'short':
        n[1]['duration'] = 0.25
        r[1]['scoreEndSeconds'] = 1.4
    if guard == 'stale':
        r[0]['scoreEndSeconds'] += 0.15
    assert reattacks(f, n, r, tracks) == (n, r, [])


def test_elastic_phrasing_reaches_reattacks_without_a_syllable_report(monkeypatch):
    from server import sung_phrasing, vocal_grid

    f, n, r, tracks = _scoop(64, 1)
    _, tail, rows = _decode(*[(64, 2 + i / 4, 0.25) for i in range(30)])
    for i, (note, row) in enumerate(zip(tail, rows)):
        note['id'] = row['noteId'] = f'tail-{i}'
        row['sourceIds'] = [note['id']]
    f.core[:2] = 64
    f.voiced[:2] = 64
    f.raw[:2] = 64
    f.curve = np.zeros((3, len(f.t), 6))
    monkeypatch.setattr(vocal_grid, 'measure', lambda *a, **kw: f)
    monkeypatch.setattr(edges, 'measure_boundary', lambda *a: (None, {}))
    grid = dict(bpm=75, timeSignature=[4, 4], offsetSeconds=0, beatInlierFraction=1, beatResidualMedianSeconds=0)
    report = dict(phaseSeconds=0, manualNoteEdits=0, referenceNotesUsed=False)
    out, times, proof = sung_phrasing.refine(
        None, n + tail, r + rows, grid, [4, 4], *tracks, report, {'stemSha256': {'vocals': ''}}, lambda: None
    )
    assert proof['moves'][-1]['kind'] == 'scooped-repeat'
    assert out[1]['midi'] == 64 and out[1]['start'] == 1.75
    assert _plain_take(f, out, times)
