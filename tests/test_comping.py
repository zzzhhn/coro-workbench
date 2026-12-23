"""Detached strings may cue a syllable. Neither a drum nor a bass alone can."""
import numpy as np
import pytest

from server.arrangement_draft import _rhythm_parts
from server.backing_spectrum import BASE, TOP, FPS, RATE, _spectrum
from server.comping import comping_cues, detached_chords
from server.storage import Cancelled


def attacks(beat, shift=0):
    return [dict(midi=35+shift, velocity=.76, sourceId='bass', isDrum=False, program=33,
                 start=t*beat, end=(t+.5)*beat, evidenceOrigins=['periodic-bass-1'])
            for t in (4, 5.5, 7, 8, 10.5, 12, 13.5)]


@pytest.mark.parametrize('bpm,shift', [(88, -3), (120, 2), (148, 5)])
def test_measures_detached_strings_at_their_own_tempo_and_register(bpm, shift):
    beat = 60/bpm
    duration = 16*beat
    events = attacks(beat, shift)
    samples = np.zeros(round(duration*RATE), np.float32)
    pitches = [59+shift, 63+shift, 66+shift]
    t = np.arange(round(.4*beat*RATE)) / RATE
    for event in events:
        start = round(event['start']*RATE)
        for m in pitches:
            samples[start:start+len(t)] += .1*np.sin(2*np.pi*440*2**((m-69)/12)*t)
    sp = _spectrum(samples, lambda: None)
    cues = detached_chords({'strings': sp}, events, beat, lambda: None)
    assert len(cues) == len(events)
    for event, cue in zip(events, cues):
        assert set(cue['pitches']) == set(pitches)
        assert abs(cue['sourceStartMs']/1000 - event['start']) < .06
        assert .1 <= (cue['sourceEndMs']-cue['sourceStartMs'])/1000 <= .65*beat
    grid = {'bpm': bpm, 'offsetSeconds': 0.}
    parts, timing = _rhythm_parts(events, grid, duration, 'fixture')
    chords = [dict(start=4, duration=4, symbol='test', pitches=pitches.copy())]
    receipt = comping_cues({'detached': cues}, parts, timing, grid, chords)
    assert [bar['start'] for bar in receipt['bars']] == [4, 8, 12]
    chords[0]['pitches'][0] += 1
    assert receipt['bars'][0]['chords'][0]['pitches'] == pitches
    # Loss of one strike must not turn its neighbours into a partial bar.
    cues.pop(1)
    assert [b['start'] for b in comping_cues({'detached': cues}, parts, timing, grid, [])['bars']] == [8, 12]
    cues[-1]['sourceStartMs'] += 300
    assert comping_cues({'detached': cues}, parts, timing, grid, []) is None


@pytest.mark.parametrize('case', ['single', 'partials', 'spill', 'staggered', 'sustained', 'early', 'late',
                                  'dropout', 'chromatic', 'drum', 'wrong-bass', 'weak', 'damaged'])
def test_bass_attacks_do_not_authorise_arbitrary_chords(case):
    sp = np.zeros((4*FPS, TOP-BASE+1), np.float32)
    event = attacks(.5)[0]
    pitches = {'single': [65], 'partials': [54, 66, 73, 78, 82], 'spill': [54, 59, 63, 66],
               'chromatic': [52, 53]}.get(case, [56, 63, 66])
    region = {'early': slice(45, 52), 'late': slice(54, 59), 'sustained': slice(50, 78),
              'drum': slice(50, 52)}.get(case, slice(50, 56))
    sp[region, np.array(pitches)-BASE] = .1 if case == 'weak' else 7
    if case == 'damaged': sp[51, 20] = np.nan
    if case == 'dropout': sp[53] = 0
    if case == 'staggered':
        sp[:53, 63-BASE:] = 0
        sp[53:, 56-BASE] = 0
        sp[53:, 66-BASE] = 0
    if case == 'wrong-bass': event['sourceId'] = 'piano'
    assert detached_chords({'other': sp}, [event], .5, lambda: None) == []


def test_detached_observations_are_optional_and_cancellable():
    def cancel():
        raise Cancelled()
    assert detached_chords({}, [], .5, cancel) == []
    assert comping_cues({}, [], {}, {}, []) is None
    with pytest.raises(Cancelled):
        detached_chords({'guitar': np.ones((100, TOP-BASE+1))}, attacks(.5), .5, cancel)
