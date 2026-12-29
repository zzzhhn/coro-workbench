"""A change of stem may continue a voice. Never create a second bass player."""
import copy

import numpy as np
import pytest

from server import stem_harmony
from server.accompaniment_bass import VERSION
from server.arrangement_draft import _rhythm_parts
from server.backing_spectrum import BASE, FPS, TOP
from server.storage import Cancelled

GRID = {'bpm': 120, 'offsetSeconds': 0.}


def line(shift=0):
    return [dict(midi=p+shift, velocity=.71, program=33, isDrum=False,
                 start=i/2, end=(i+1)/2, sourceId='bass', evidenceOrigins=['periodic-bass-1'])
            for i, p in enumerate([29, 31, 35, 36, 37, 31])]


def chord_stem(shift=0, intervals=(0, 16, 22)):
    samples = np.zeros((6*FPS, TOP-BASE+1), np.float32)
    for i, bottom in enumerate((41, 43, 47)):
        for higher in intervals:
            samples[(3+i)*FPS:(4+i)*FPS, bottom+shift+higher-BASE] = 30.
    return samples


def resolve(monkeypatch, spectra, events, check=lambda: None):
    monkeypatch.setattr(stem_harmony, 'read_spectra', lambda *_: spectra)
    return stem_harmony.resolve_accompaniment(None, events, GRID, 6, check)


@pytest.mark.parametrize(('source', 'shift'), [('guitar', 0), ('piano', -4), ('other', 5)])
def test_low_chord_voice_enters_only_after_bass_stops(monkeypatch, source, shift):
    events = line(shift)
    events.append(dict(start=4., end=4.1, program=128, midi=36, velocity=.9, isDrum=True))
    saved = copy.deepcopy(events)
    before, _ = _rhythm_parts(events, GRID, 6, 'example')
    result, chords, report = resolve(monkeypatch, {source: chord_stem(shift)}, events)
    assert events == saved and result[:len(events)] == saved
    assert chords and report['lowVoice']['stems'] == [source]
    extra = result[len(events):]
    assert [(e['midi'], e['start'], e['end']) for e in extra] == [(p+shift, 3+i, 4+i)
                                                                for i, p in enumerate((41, 43, 47))]
    assert all(e['sourceId'] == source and e['evidenceOrigins'] == [VERSION] for e in extra)
    (low, kit), audit = _rhythm_parts(result, GRID, 6, 'example')
    assert kit == before[1] and low['notes'][:6] == before[0]['notes']
    assert [e['start'] for e in low['notes'][6:]] == [6, 8, 10]
    assert audit['bass']['outputNotes'] == 9
    for n, clock in zip(low['notes'][6:], audit['bass']['boundaryChanges'][6:]):
        assert clock['noteId'] == n['id'] and clock['sourceId'] == source
        assert clock['scoreStartSeconds'] == clock['sourceStartSeconds']


@pytest.mark.parametrize('case', ['silent', 'one-note', 'harmonics', 'octave', 'uncertain', 'detached',
                                  'conflict', 'bleed', 'no-stem', 'manual', 'truncated', 'too-little-harmony'])
def test_rejects_borrowing_a_melody_or_an_unanchored_line(monkeypatch, case):
    events, stem = line(), chord_stem()
    spectra = {'piano': stem}
    if case == 'silent':
        stem[:] = 0
    elif case == 'one-note':
        stem[4*FPS:] = 0
    elif case == 'harmonics':
        spectra['piano'] = chord_stem(intervals=(0, 12, 19, 24, 28, 31, 34))
    elif case == 'octave':
        spectra['piano'] = chord_stem(intervals=(0, 16, 28, 40))
    elif case == 'uncertain':
        stem[3*FPS:, 39-BASE] = 28
    elif case == 'detached':
        for event in events:
            event.update(start=event['start']/2, end=event['end']/2)
    elif case == 'conflict':
        spectra['other'] = chord_stem(1)
    elif case == 'bleed':
        events.append({**events[-1], 'start': 4, 'end': 4.5})
    elif case == 'no-stem':
        events = []
    elif case == 'manual':
        events[0].pop('evidenceOrigins')
    elif case == 'truncated':
        spectra['piano'] = stem[:-8]
    elif case == 'too-little-harmony':
        monkeypatch.setattr(stem_harmony, 'analyze_accompaniment', lambda *a, **kw: ([], {'coverage': .01}))
    saved = copy.deepcopy(events)
    result, _, report = resolve(monkeypatch, spectra, events)
    assert saved == events == result and 'lowVoice' not in report


def test_cancel_while_searching_for_low_voice(monkeypatch):
    def stop():
        raise Cancelled()
    with pytest.raises(Cancelled):
        resolve(monkeypatch, {'other': chord_stem()}, line(), check=stop)


def picked(shift=0, upper=(4, 10), held=False):
    bank = np.zeros((16*FPS, TOP-BASE+1), np.float32)
    # A short brush above a re-attacked low string. Neither is legato.
    for i, bottom in enumerate([53]*4 + [55]*4 + [48]*4):
        a = 100+16*i
        bank[a:a+(16 if held else 10), bottom+shift-BASE] = 28
        for interval in upper:
            bank[a+3:a+13, bottom+shift+interval-BASE] = 16
    return bank


@pytest.mark.parametrize(('role', 'shift'), [('guitar', 0), ('piano', -3)])
def test_regularly_plucked_lower_voice_survives_the_change_of_instrument(role, shift):
    from server.accompaniment_bass import exposed_bass
    events = line(shift)
    found = exposed_bass({role: picked(shift)}, events, .64, lambda: None, offset=.16)
    assert [n['midi'] for n in found] == [53+shift]*4 + [55+shift]*4 + [48+shift]*4
    assert all(n['sourceId'] == role and n['evidenceOrigins'] == [VERSION] for n in found)
    assert [(n['start'], n['end']) for n in found[:2]] == [(4., 4.4), (4.64, 5.04)]


@pytest.mark.parametrize('case', ['sustain', 'partials', 'same-stem-rival', 'other-stem', 'isolated', 'occupied'])
def test_no_pulse_by_grid_alone(case):
    from server.accompaniment_bass import exposed_bass
    events = line()
    stem = picked(held=case == 'sustain', upper=(12, 19, 24) if case == 'partials' else (4, 10))
    spectra = {'other': stem}
    if case == 'same-stem-rival':
        stem[100:292, 43-BASE] = 26
    if case == 'other-stem':
        spectra['piano'] = picked(-4)
    if case == 'isolated':
        stem[160:] = 0
    if case == 'occupied':
        events.append({**events[-1], 'start': 3., 'end': 13.})
    assert exposed_bass(spectra, events, .64, lambda: None, offset=.16) == []
