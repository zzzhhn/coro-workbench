import copy

import numpy as np
import pytest

from server.vocal_embellishment import review_scoops


def fixture(*, first=60, last=62, plate=.02, merged=False, breaks=False, reattack=False,
            boundary=.01, ownership='supported', repeat=False, melisma=False, words=None):
    a = {'id': 'a', 'midi': first, 'start': 1., 'end': 1.12, 'segment': 3}
    b = {'id': 'b', 'midi': last, 'start': 1.12, 'end': 1.55, 'segment': 3}
    events = [a, b]
    notes = [{'id': 'a', 'midi': first, 'start': 2., 'duration': .25},
             {'id': 'b', 'midi': last, 'start': 2.25, 'duration': .75}]
    timings = [{'noteId': 'a', 'sourceIds': ['a'], 'wordId': words[0] if words else None},
               {'noteId': 'b', 'sourceIds': ['b'], 'wordId': words[1] if words else None}]
    if merged:
        notes = [dict(notes[1], id='a~b', start=2., duration=1.)]
        timings = [{'noteId': 'a~b', 'sourceIds': ['a', 'b'], 'wordId': None}]
    if repeat or melisma:
        c = {'id': 'c', 'midi': first if repeat else 64, 'start': .88, 'end': 1., 'segment': 3}
        events.insert(0, c)
        notes.insert(0, {'id': 'c', 'midi': c['midi'], 'start': 1.75, 'duration': .25})
        timings.insert(0, {'noteId': 'c', 'sourceIds': ['c'], 'wordId': None})
    t = np.arange(0., 2., .01)
    f = np.interp(t, [1., 1.+plate, 1.13, 1.75], [first, first, last, last])
    voiced = np.where((t >= .98) & (t < 1.60), .99, 0.)
    if breaks:
        voiced[(t > 1.06) & (t < 1.11)] = 0.
    contour = {'time': t, 'f0': 440*2**((f-69)/12), 'activation': voiced}
    boundaries = {'time': t, 'edge': np.full(len(t), boundary)}
    return notes, timings, events, contour, dict(seconds_per_beat=.5,
        owns_span=lambda *_: {'status': ownership}, reattack_at=lambda _: reattack, boundary=boundaries)


@pytest.mark.parametrize('index', [0, 1])
def test_a_spoken_attack_cannot_become_a_sung_scoop(index):
    notes, timings, events, contour, options = fixture()
    notes[index]['vocalDelivery'] = 'spoken'
    candidate, _ = review_scoops(notes, timings, events, contour, **options)
    assert candidate == notes


@pytest.mark.parametrize('first,last', [(60, 62), (62, 60)])
def test_voiced_passage_becomes_a_scoop_on_the_same_score_cell(first, last):
    notes, timings, events, contour, options = fixture(first=first, last=last)
    original = copy.deepcopy(notes)
    candidate, receipts = review_scoops(notes, timings, events, contour, **options)
    assert notes == original
    assert candidate == [{'id': 'b', 'midi': last, 'start': 2., 'duration': 1.}]
    row, = receipts
    assert row['action'] == 'replace-written-prefix'
    assert row['gesture'] == 'glide-in'
    assert row['sourceIds'] == ['a', 'b']
    assert row['scoreNoteId'] == 'b'
    assert len(row['curve']) >= 4


@pytest.mark.parametrize('arguments,reasons', [
    ({'plate': .08}, 'stable-prefix'), ({'repeat': True}, 'nearby-repeated-pitch'),
    ({'melisma': True}, 'connected-short-run'), ({'words': ('a', 'b')}, 'lyric-boundary'),
    ({'breaks': True}, 'insufficient-voicing'), ({'reattack': True}, 'pcm-reattack'),
    ({'boundary': .31}, 'phone-boundary'), ({'ownership': 'unknown'}, 'voice-ownership'),
    ({'ownership': 'backing'}, 'voice-ownership'),
])
def test_protected_notes_survive(arguments, reasons):
    notes, timings, events, contour, options = fixture(**arguments)
    candidate, receipts = review_scoops(notes, timings, events, contour, **options)
    assert candidate == notes
    assert any(row['sourceIds'] == ['a', 'b'] and reasons in row['vetoes'] for row in receipts)


def test_already_joined_note_only_gets_a_performance_receipt():
    notes, timings, events, contour, options = fixture(merged=True)
    candidate, receipts = review_scoops(notes, timings, events, contour, **options)
    assert candidate == notes
    assert receipts[0]['action'] == 'annotate-existing-scoop'


def test_ambiguous_source_mapping_never_changes_score():
    notes, timings, events, contour, options = fixture()
    candidate, receipts = review_scoops(notes, timings + [dict(timings[0])], events, contour, **options)
    assert candidate == notes
    assert receipts[0]['vetoes'] == ['score-map']


def test_missing_boundary_is_unknown():
    notes, timings, events, contour, options = fixture()
    options['boundary'] = None
    candidate, receipts = review_scoops(notes, timings, events, contour, **options)
    assert candidate == notes
    assert 'missing-phone-boundary' in receipts[0]['vetoes']


def test_onset_preview_retains_written_note_and_detects_a_continuous_bend():
    from server.vocal_embellishment import preview_onsets

    notes, timings, events, contour, options = fixture(merged=True)
    original = copy.deepcopy(notes)
    rows = preview_onsets(notes, timings, events, contour, **{k: v for k, v in options.items()
                                                          if k != 'seconds_per_beat'})
    assert notes == original
    row, = rows
    assert row['action'] == 'render-recorded-onset'
    assert row['newNote'] == notes[0]
    assert row['sourcePitches'] == [60, 62]
    options['owns_span'] = lambda *_: {'status': 'chop'}
    rows = preview_onsets(notes, timings, events, contour, **{k: v for k, v in options.items()
                                                          if k != 'seconds_per_beat'})
    assert rows == []
