"""Synthetic inputs for the offline same-note response trial."""
import copy

import pytest

from scripts import lead_answer_trial as trial


def note(key, pitch, beat, duration=1., origin="transcribed"):
    return dict(id=key, start=beat, duration=duration, midi=pitch, velocity=.7, origin=origin)


def scores():
    tune = [note("call", 54, 0), note("answer", 54, 1), note("return", 56, 4)]
    src = dict(parts=[dict(id="game-vocals", notes=tune)], source=dict(analysis={}),
               measures=2, tempo=100, timeSignature=[4, 4])
    parts = [dict(id="solo", role="lead", notes=copy.deepcopy(tune))]
    for key, pitch, bounds in (("s", 71, [65, 78]), ("a", 65, [57, 69]),
                               ("t", 60, [55, 65]), ("b", 43, [40, 55])):
        parts.append(dict(id="voice-"+key, role="harmony" if key != "b" else "bass", range=bounds, volume=.65,
                          notes=[note("pad-"+key, pitch, 0, 2, "arranged")]))
    draft = dict(**{**copy.deepcopy(src), "parts": parts}, title="Draft",
                 arrangement=dict(options={"transpose": 0}, revision=1, measureMap=[1, 2]))
    return src, draft, [dict(note=tune[1])]


def test_only_a_new_copy_can_assign_an_answer():
    source, draft, findings = scores()
    frozen = copy.deepcopy((source, draft))
    result, moves = trial.route(source, draft, findings)
    assert (source, draft) == frozen
    assert len(moves) == 1
    assert [n["id"] for n in result["parts"][0]["notes"]] == ["call", "return"]
    assert result["parts"][2]["notes"] == [note("pad-a", 65, 0, 1, "arranged"),
                                            dict(note("response-answer", 66, 1, 1, "arranged"), lyric="da")]
    for i in (1, 3, 4):
        assert result["parts"][i] == draft["parts"][i]


@pytest.mark.parametrize("case", ["locked", "manual", "stale", "muted", "slur", "occupied",
                                   "other_take", "transposed", "held", "unseated", "reference"])
def test_no_partial_transfer_on_conflict(case):
    source, draft, findings = scores()
    if case == "locked":
        draft["arrangement"]["locks"] = [{"firstBar": 1, "lastBar": 1}]
    elif case == "manual":
        draft["parts"][2]["notes"][0]["origin"] = "manual"
    elif case == "stale":
        draft["parts"][0]["notes"][1]["midi"] += 1
    elif case == "muted":
        draft["parts"][2]["muted"] = True
    elif case == "slur":
        draft["parts"][2]["notes"][0]["slurTo"] = "next"
    elif case == "occupied":
        draft["parts"][2]["notes"][0]["duration"] = 4
    elif case == "other_take":
        draft["arrangement"]["revision"] = 2
    elif case == "transposed":
        draft["arrangement"]["options"]["transpose"] = 2
    elif case == "held":
        source["source"]["analysis"]["leadOwnership"] = {"intervals": [{"reason": "listener-track-held"}]}
    elif case == "unseated":
        findings.append(dict(note=note("missing", 52, 6)))
    elif case == "reference":
        source["source"]["analysis"]["confirmedBranchPhrases"] = {"phrases": ["chosen"]}
    frozen = copy.deepcopy((source, draft))
    assert trial.route(source, draft, findings) is None
    assert frozen == (source, draft)


def test_a_hold_or_a_shared_ending_is_not_a_missing_release():
    line = [dict(note=note(f"n-{i}", 60, i), start=t, end=t+.45, midi=60)
            for i, t in enumerate([1., 1.45, 4.])]
    ended = [line[0], line[2]]
    assert not list(trial._divergences(line, line, line, set(), .5))
    assert not list(trial._divergences(line, line, ended, {"n-1"}, .5))
    assert [e["note"]["id"] for e in trial._divergences(line, line, ended, set(), .5)] == ["n-1"]


def test_repeated_audio_requires_a_common_third_occurrence_and_both_decodes():
    a = dict(note=note("a", 55, 1), release="mixed", matches={14.2: .82})
    b = dict(note=note("b", 55, 8), release="isolated", matches={14.3: .84})
    assert trial._paired([a, b]) == [a, b]
    assert not trial._paired([a, {**b, "matches": {16.: .84}}])
    assert not trial._paired([a, {**b, "release": "mixed"}])


def test_portable_export_can_omit_links_but_not_listener_decisions():
    src, _, _ = scores()
    src["source"]["analysis"] = {"rawProjectUrl": "job", "quality": {"leadAudioUrl": "local", "engine": "v1"}}
    saved = copy.deepcopy(src)
    saved["source"]["analysis"] = {"quality": {"engine": "v1"}}
    assert trial._portable_analysis(src) == trial._portable_analysis(saved)
    saved["source"]["analysis"]["leadOwnership"] = {"intervals": ["preserve"]}
    assert trial._portable_analysis(src) != trial._portable_analysis(saved)
