"""Sung syllables need their own clock and evidence, independent of score references."""

from contextlib import nullcontext
from copy import deepcopy
from pathlib import Path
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


@pytest.mark.parametrize('conflict', ['none', 'lead', 'pitch', 'onset', 'drone', 'guard', 'faint'])
def test_exposed_answer_needs_two_agreeing_decodes_and_a_real_gap(monkeypatch, conflict):
    from server import sung_answers

    f, ns, rows = voice((62, 0, .5), (64, 4, 1))
    phrase = [dict(start=a, end=b, midi=m) for a, b, m in
              [(1.2, 1.6, 64), (1.6, 2., 66), (2., 3.2, 69)]]
    f.events[0] = deepcopy(phrase)
    f.events[2] = phrase
    if conflict == 'lead':
        f.events[1] = [dict(start=2.2, end=2.7, midi=64)]
    if conflict == 'pitch':
        f.events[0][1]['midi'] += 12
    if conflict == 'onset':
        f.events[0][1]['start'] += .08
    if conflict == 'drone':
        for e in f.events[0] + f.events[2]:
            e['midi'] = 65
    if conflict == 'guard':
        ns[0]['slurTo'] = ns[1]['id']
    monkeypatch.setattr(sung_answers, '_series',
                        lambda reader, a, b, tones: {m: .25 if conflict == 'faint' else 2 for m in tones})
    monkeypatch.setattr(sung_answers.sf, 'SoundFile', lambda _: nullcontext())
    scored, timing, proof = sung_answers.resolve(Path('.'), f, ns, rows, lambda: None)
    if conflict != 'none':
        assert (scored, timing, proof) == (ns, rows, [])
        return
    assert [n['midi'] for n in scored] == [62, 64, 66, 69, 64]
    assert all(len(u['sourceIds']) == 2 for u in timing[1:4])
    assert proof[0]['before'] == [] and _plain_take(f, scored, timing)
    # The ownership pass must retain this whole response, even though
    # it originates on the backing branch. Never endorse a stale edit.
    from server import lead_ownership, lead_recovery, sung_returns
    audit = dict(version=lead_recovery.VERSION, events=[], phrases=[], referenceNotesUsed=False)
    saved = sung_returns._answer_receipt(audit, proof, scored, timing)
    project = {'source': {'analysis': {'quality': {
        'leadRecoveryVersion': lead_recovery.VERSION, 'leadRecoveredNotes': 3}}}}
    evidence = {'phraseRecovery': saved, 'timing': timing}
    assert lead_ownership._recovered(project, {'notes': scored}, evidence) == {n['id'] for n in scored[1:4]}
    assert not audit['events'] and len(saved['phrases']) == 1
    changed = deepcopy(timing)
    changed[2]['sourceStartSeconds'] += .01
    assert not sung_returns._answer_receipt(audit, proof, scored, changed)
    assert not lead_ownership._recovered(project, {'notes': scored}, dict(evidence, timing=changed))
    assert not sung_returns._answer_receipt(audit, proof, [*scored[:2], *scored[3:]], [*timing[:2], *timing[3:]])


@pytest.mark.parametrize('cue', ['repeated', 'vowel', 'boundary', 'carrier', 'other'])
def test_repeat_in_an_accented_entry_needs_a_consonant_and_stable_voice(cue):
    from server.sung_returns import resolve
    f, ns, ts = voice((60, 0, .5), (64, 1, 1), (66, 2, .5))
    f.activity[:2, 4] = 20
    f.novel[:2, 6] = 4
    curve = (np.array([1.21]), np.array([.04]))
    if cue == 'vowel':
        f.novel[0, 6] = 0
    if cue == 'boundary':
        curve[1][0] = .001
    if cue == 'carrier':
        ts[1]['sourceEndSeconds'] = 1.22
    if cue == 'other':
        f.voiced[1, 6] = 59
    out, timing, changes = resolve(f, ns, ts, curve, [])
    if cue == 'repeated':
        assert [a['start'] for a in out] == [0, 1, 1.5, 2]
        assert timing[2]['sourceStartSeconds'] == timing[1]['sourceEndSeconds'] == 1.21
        assert _plain_take(f, out, timing)
    else:
        assert (out, timing, changes) == (ns, ts, [])


def test_a_soft_run_must_be_audible_on_both_sides_of_the_written_attack():
    from server.sung_returns import resolve
    f, ns, ts = voice((62, 0, .5), (67, 1, .75), (64, 1.75, .5), (64, 2.25, .25), (65, 2.5, .5))
    f.core[:2, 6] = f.voiced[:2, 6] = 64
    f.activity[:2, 4] = 16
    f.novel[:2, 6] = 14
    curve = np.array([1.20, 1.6]), np.array([.045, .06])
    out, timing, _ = resolve(f, ns, ts, curve, [])
    assert [n['midi'] for n in out] == [62, 67, 64, 64, 64, 64, 65]
    assert _plain_take(f, out, timing)
    curve[1][1] = .002
    assert resolve(f, ns, ts, curve, [])[:2] == (ns, ts)


def test_transposed_rhythm_checks_two_local_consonants_before_splitting_a_run():
    from server.sung_returns import resolve
    f, ns, ts = voice((70, 0, .5), (70, .5, .5), (70, 1, .25), (68, 1.25, .5))
    f.raw = np.zeros_like(f.core)
    f.raw[:2, [0, 2, 4, 5]] = [70, 70, 70, 68]
    curve = np.array([.2, .6]), np.array([.04, .04])
    assert resolve(f, ns, ts, curve, [])[:2] == (ns, ts)
    for i in [20, 40]:
        f.raw[:2, i:i+6] = [65, 65, 65, 65, 65, 63]
        f.core[:2, i:i+6] = f.raw[:2, i:i+6]
    out, clock, moves = resolve(f, ns, ts, curve, [])
    assert [n['midi'] for n in out] == [70, 70, 70, 70, 70, 68]
    assert _plain_take(f, out, clock) and len(moves) == 2
    curve[1][1] = .001
    assert resolve(f, ns, ts, curve, [])[:2] == (ns, ts)
    curve[1][1] = .04
    f.raw[1, 25] = 62
    assert resolve(f, ns, ts, curve, [])[:2] == (ns, ts)


def test_delayed_vowel_after_breath_needs_two_sustained_centres():
    from server.sung_returns import resolve
    f, ns, ts = voice((72, 0, .5), (67, 1.5, 1), (70, 2.5, .5))
    f.core[:2, 6] = f.voiced[:2, 6] = 0
    f.core[:2, 7] = f.voiced[:2, 7] = 65
    f.novel[:2, 8] = 8
    curve = np.array([1.61]), np.array([.05])
    out, clock, _ = resolve(f, ns, ts, curve, [])
    assert [n['midi'] for n in out] == [72, 65, 67, 70]
    assert clock[1]['sourceIds'] == clock[2]['sourceIds'] == ts[1]['sourceIds']
    assert _plain_take(f, out, clock)
    f.voiced[1, 7] = 66.4
    assert resolve(f, ns, ts, curve, [])[:2] == (ns, ts)
