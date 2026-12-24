"""A voice can be periodic without aiming for a written note."""
import numpy as np

from server.singing_evidence import acoustic_evidence
from server.singing_pipeline import build_singing_notes
from server.game import replace_lead


def sing(tmp_path, contours, *, step=.5, offset=0., confidence=.96, omit=(), silent=()):
    # Independent FCPE-like measurements in *seconds*, before score quantization.
    rate = 16000
    time = np.arange(0, len(contours) * step + .2, .01)
    freq = np.zeros_like(time)
    events = []
    wave = np.zeros(round((time[-1] + .01) * rate))
    for i, curve in enumerate(contours):
        start = step * i + .1
        end = start + step * .64
        if i not in omit:
            events.append(dict(id=str(i), start=start, end=end, midi=60 + i % 2 * 2))
        frames = np.flatnonzero((time >= start) & (time < end))
        x = np.linspace(0, 1, len(frames))
        hz = 440 * 2 ** ((curve(x) - 69) / 12)
        freq[frames] = hz
        samples = np.arange(round(start * rate), round(end * rate))
        f = np.interp(samples / rate, time[frames], freq[frames])
        if i not in silent:
            wave[samples] = .15 * np.sin(np.cumsum(f * 2 * np.pi / rate))
    path = tmp_path / "contour.npz"
    np.savez(path, time=time, f0=freq, activation=np.where(freq > 0, confidence, 0.))
    signals = acoustic_evidence(wave, rate, path)
    return build_singing_notes(events, [], dict(bpm=120, offsetSeconds=offset), "C", signals)


def test_falling_and_rising_speech_keeps_attacks_then_returns_to_singing(tmp_path):
    curves = [lambda x: 62 - 5*x, lambda x: 60 + 4*x, lambda x: 62 - 3.5*x, lambda x: 64 - 4*x,
              lambda x: 60 + .11*np.sin(x*9), lambda x: 62 + .11*np.sin(x*9)]
    notes, audit = sing(tmp_path, curves, offset=-.4)
    assert [n["id"] for n in notes] == list("012345")
    assert [n.get("vocalDelivery") for n in notes] == ["spoken"] * 4 + [None, None]
    assert [n["midi"] for n in notes] == [60, 62, 60, 62, 60, 62]  # reversible model candidates
    assert [n["start"] for n in notes] == [1, 2, 3, 4, 5, 6]
    assert audit["vocalDelivery"]["spoken"] == 4


def test_review_hint_describes_the_notated_result_only():
    project = {'parts': [], 'source': {'engine': 'demo'}, 'measures': 1}
    note = dict(id="one", start=0, duration=1, midi=65)
    audit = dict(lyricsProvided=False, spokenNotes=1)
    written = replace_lead(project, [{**note, "vocalDelivery": "spoken"}], audit, "job")
    raw = replace_lead(project, [note], audit, "job", raw=True)
    assert any("节奏念白" in row and "唱法" in row for row in written["source"]["warnings"])
    assert not any("节奏念白" in row for row in raw["source"]["warnings"])


def test_fast_locked_notes_and_repeated_sung_syllables_are_not_speech(tmp_path):
    notes, _ = sing(tmp_path, [lambda x: 61.8 + .1*x] * 14, step=.18)
    assert all("vocalDelivery" not in n for n in notes)


def test_short_vowels_with_settled_cores_and_bent_releases_are_still_sung(tmp_path):
    # A pitched syllable can sit on a target for only a tenth of a second,
    # followed by an equally long release. Whole-vowel drift looks like speech.
    def release(x):
        return 63 + .09*np.sin(15*x) + 4*np.maximum(x-.45, 0)/.55
    for hz in (1, -1):
        curves = [lambda x, i=i: 60 + i + hz*(release(x) - 63) for i in range(4)]
        notes, report = sing(tmp_path, curves, step=.32)
        assert len(notes) == 4
        assert report['vocalDelivery']['spoken'] == 0
        assert all('vocalDelivery' not in n for n in notes)


def test_count_does_not_swallow_the_pitched_answer_at_the_same_pulse(tmp_path):
    swipe = lambda x: 63 - 4*x
    landing = lambda x: 60 + 5*np.maximum(0, x-.46)/.54
    notes, _ = sing(tmp_path, [swipe]*4 + [landing]*2, step=.32)
    assert [n.get('vocalDelivery') for n in notes] == ['spoken']*4 + [None]*2


def test_scoops_vibrato_and_one_isolated_glide_do_not_force_speech(tmp_path):
    notes, _ = sing(tmp_path, [lambda x: 60 - 4*np.maximum(1 - x*2.5, 0),
                               lambda x: 62 + .67*np.sin(12*x),
                               lambda x: 62 - 4*x,
                               lambda x: 62 + .11*x] * 2)
    assert all("vocalDelivery" not in n for n in notes)


def test_weak_pitch_confidence_alone_cannot_turn_a_singer_into_speech(tmp_path):
    notes, _ = sing(tmp_path, [lambda x: 66 - 7*x] * 8, confidence=.04)
    assert len(notes) == 8 and all("vocalDelivery" not in n for n in notes)


def test_missing_count_attacks_require_independent_voiced_and_energy_evidence(tmp_path):
    curves = [lambda x: 62 - 5*x] * 4 + [lambda x: 65 + .1*x]
    notes, detail = sing(tmp_path, curves, offset=.1, omit=(2, 3))
    assert [n['start'] for n in notes] == [0, 1, 2, 3, 4]
    assert [n.get('vocalDelivery') for n in notes] == ['spoken'] * 4 + [None]
    assert [t['noteId'] for t in detail['timing']] == [n['id'] for n in notes]
    assert [t['sourceIds'] for t in detail['timing']] == [['0'], ['1'], [], [], ['4']]
    assert detail['vocalDelivery']['recovered'] == 2
    assert all('lyric' not in n for n in notes)
    assert [n['id'] for n in sing(tmp_path, curves, offset=.1, omit=(2, 3), silent=(2, 3))[0]] == ['0', '1', '4']
    # A single matched note, or an isolated glide, cannot create an entire rap.
    assert len(sing(tmp_path, curves, offset=.1, omit=(1, 2, 3))[0]) == 2


def test_one_sung_slide_split_into_note_windows_is_not_a_spoken_run(tmp_path):
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., .8, .01)
    rows = [dict(noteId=str(i), sourceStartSeconds=s, sourceEndSeconds=s+.18) for i,s in enumerate([0.,.25,.5])]
    assert infer_delivery(rows, t, 61-19*t, np.ones(len(t), bool))['spoken'] == 0


def inflected_phrase(*, transpose=0., sustained=False, cut=False, hop=.01):
    """Irregular subdivisions, a held answer and a decoy in a different register."""
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., 1.5, hop)
    f = np.full(len(t), np.nan)
    def sound(at, end, contour):
        segment = (t >= at) & (t < end)
        f[segment] = transpose + contour((t[segment] - at) / (end - at))
    # The decoder divides one continuous fall into several word candidates.
    sound(.10, .56, lambda x: 64 - 6 * (np.maximum(x-.55, 0) / .45 if sustained else x))
    if not cut:
        sound(.62, .70, lambda x: 63 - 3.8*x)
    sound(.77, 1.14, lambda x: 59 + .07*np.sin(20*x))
    sound(1.18, 1.28, lambda x: 77 - 4*x)
    times = [(.10, .25), (.25, .42), (.42, .56), (.62, .70), (.77, 1.14), (1.18, 1.28)]
    rows = [dict(noteId=str(i), sourceStartSeconds=a, sourceEndSeconds=b)
            for i, (a, b) in enumerate(times)]
    return infer_delivery(rows, t, f, np.isfinite(f))


def test_quick_inflections_allow_irregular_spacing_but_require_a_separate_attack():
    for shift, hop in [(0., .01), (-12., .005), (4.5, .01)]:
        audit = inflected_phrase(transpose=shift, hop=hop)
        assert [n['noteId'] for n in audit['notes']] == list('0123')
        assert audit['recovered'] == 0
        assert all(n['stableMs'] < 125 for n in audit['notes'])
    # The disjoint register cannot supply a second inflection.
    assert inflected_phrase(cut=True)['spoken'] == 0
    assert inflected_phrase(sustained=True)['spoken'] == 0


def test_contour_duration_is_not_the_time_spent_holding_one_pitch():
    from server.vocal_delivery import _nuclei
    time = np.arange(0, .53, .01)
    glide, = _nuclei(time, 65 - time * 12, np.ones(len(time), bool), .01)
    assert glide.locked < .07
    assert glide.motion < -5
    # Recovery from evenly spaced pulses is deliberately restricted to short vowels.
    assert not glide.moving


def test_a_tracker_dropout_in_a_sustained_glide_is_not_an_articulation():
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., .65, .01)
    rows = [dict(noteId=str(i), sourceStartSeconds=s, sourceEndSeconds=s+.14)
            for i, s in enumerate((.01, .15, .29, .49))]
    # Two strong segments separated by an F0 dropout but no energy boundary.
    voiced = (t < .41) | (t >= .49)
    assert infer_delivery(rows, t, 67-t*18, voiced, attack=lambda _: False)['spoken'] == 0


def test_a_brief_vowel_gets_its_full_unvoiced_consonant_gate_but_not_the_next_landing():
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., 1.01, .01)
    voiced = ((t >= .08) & (t < .16)) | ((t >= .29) & (t < .58)) | (t >= .62)
    f = np.where(t < .2, 66-t*54, np.where(t < .6, 63-(t-.29)*18, 58.))
    def result(end):
        rows = [dict(noteId=str(i), sourceStartSeconds=a, sourceEndSeconds=b)
                for i, (a, b) in enumerate(((.01, .24), (.29, .43), (.43, end)))]
        return [n['noteId'] for n in infer_delivery(rows, t, f, voiced, attack=lambda _: True)['notes']]
    assert result(.60) == ['0', '1', '2']
    assert result(.98) == ['0', '1']


def test_overlapping_delivery_rules_share_the_audit_but_not_recovery_anchors():
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., 1.3, .01)
    f = np.full(len(t), np.nan)
    for start in (.1, .5, .9):
        active = (t >= start) & (t < start+.30)
        f[active] = 64 - 18*(t[active]-start)
    # The first gate starts later than its vowel. Only the rapid rule can
    # match it, while the same vowel also belongs to a regular group.
    rows = [dict(noteId=str(i), sourceStartSeconds=a, sourceEndSeconds=b)
            for i, (a, b) in enumerate(((.23, .39), (.5, .65), (.65, .8), (.9, 1.14)))]
    audit = infer_delivery(rows, t, f, np.isfinite(f))
    assert audit['unmatchedNucleiSeconds'] == []
    assert [n['noteId'] for n in audit['notes']] == ['0', '1', '2', '3']
    assert audit['recovered'] == 0


def test_duplicate_pitch_proposals_do_not_make_two_bends_a_rapid_phrase():
    from server.vocal_delivery import infer_delivery
    t = np.arange(0., .65, .01)
    voiced = ((t >= .08) & (t < .18)) | ((t >= .29) & (t < .58))
    f = np.where(t < .2, 66-t*54, 63-(t-.29)*18)
    times = [(.08, .18), (.08, .18), (.29, .58)]
    rows = [dict(noteId=str(i), sourceStartSeconds=a, sourceEndSeconds=b)
            for i, (a, b) in enumerate(times)]
    assert infer_delivery(rows, t, f, voiced, attack=lambda _: True)['spoken'] == 0
