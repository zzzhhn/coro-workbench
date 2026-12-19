"""An articulated, unscored vocal gesture is different from a bent note or a rest."""

from copy import deepcopy

import numpy as np
import pytest


def example(problem='', *, shift=0, bpm=112, trend=-1, hop=0.01):
    from server.backing_spectrum import BASE, FPS, TOP

    grid = dict(offsetSeconds=-0.1, bpm=bpm)
    beat = 60 / bpm
    start = grid['offsetSeconds'] + 3 * beat
    a, b = start + 0.018, start + 0.458
    t = np.arange(0, 4, hop)
    x = np.clip((t - a) / (b - a), 0, 1)
    curve = 63 + shift + trend * 5.4 * x
    if problem == 'held':
        curve[:] = 63.2 + shift
    elif problem == 'landing':
        curve = 63 + shift + trend * 5.4 * np.minimum(1, x * 1.85)
    elif problem == 'two notes':
        curve = np.where(x < 0.45, 64.0, 59.0)
    elif problem == 'scoop':
        curve = 63 + shift + trend * 5.4 * np.sin(np.pi * x)
    active = (t >= a) & (t < b)
    if problem == 'legato':
        active |= (t > a - 0.32) & (t < a)
    if problem == 'flicker':
        edge = np.flatnonzero(active)[0]
        active[:edge] = True
        active[[edge - 7, edge - 3]] = False
        curve[:edge] += 4

    def track(pitch):
        return dict(time=t, f0=440 * 2 ** ((pitch - 69) / 12), activation=active * 0.96)

    isolated, mixed = track(curve), track(curve + 0.15)
    if problem == 'silent':
        mixed['activation'][:] = 0
    if problem == 'wrong branch':
        mixed = track(curve + 12)
    if problem == 'late':
        mixed['time'] = t + 0.3
    if problem == 'weak':
        isolated['activation'] *= 0.4
    if problem == 'dropout':
        mixed['activation'][(x > 0.2) & (x < 0.87)] = 0
    # Two independent acoustic peaks along the sweep, not a sustained whistle.
    peaks = np.zeros((4 * FPS, TOP - BASE + 1))
    for i, p in enumerate(np.interp(np.arange(4 * FPS) / FPS, t, curve)):
        if problem == 'stationary':
            p = 61
        k = round(p) - BASE
        peaks[i, k] = 8
        if problem != 'whistle':
            peaks[i, k + 12] = 3
        if problem == 'upper octave only':
            peaks[i, k] = 0
            peaks[i, k + 24] = 1.5
    notes, clock = [], []
    for key, at in [('l', 2.0), ('r', 4.5)]:
        s = grid['offsetSeconds'] + beat * at
        notes.append(dict(id=key, midi=60, start=at, duration=0.5, velocity=0.6, origin='transcribed'))
        clock.append(
            dict(
                noteId=key,
                sourceStartSeconds=s,
                sourceEndSeconds=s + 0.5 * beat,
                scoreStartSeconds=s,
                scoreEndSeconds=s + 0.5 * beat,
                fallback=False,
            )
        )
    extra = []
    if problem == 'occupied':
        extra = [dict(sourceStartSeconds=a + 0.1, sourceEndSeconds=b - 0.1)]
    if problem == 'held behind attack':
        extra = [
            dict(sourceStartSeconds=a - 1, sourceEndSeconds=b + 0.2),
            dict(sourceStartSeconds=a - 0.2, sourceEndSeconds=a - 0.1),
        ]
    if problem == 'written':
        notes[0]['origin'] = 'manual'
    if problem == 'connected':
        notes[0]['slurTo'] = 'r'
    if problem == 'unreliable':
        clock[0]['fallback'] = True
    if problem == 'unreliable pickup':
        clock[1]['fallback'] = True
    if problem == 'stale':
        clock[1]['noteId'] = 'another-take'
    if problem == 'broken witness':
        extra = [dict(sourceStartSeconds=np.nan, sourceEndSeconds=b)]
    if problem == 'invalid grid':
        grid['bpm'] = 0
    if problem == 'score collision':
        notes[0]['duration'] = 1.25
        clock[0]['scoreEndSeconds'] = start + 0.25 * beat
    if problem == 'real collision':
        clock[1]['sourceStartSeconds'] = b - 0.08
    if problem == 'lyric':
        notes[1]['lyric'] = 'so'
    return notes, clock, grid, isolated, mixed, peaks, extra


@pytest.mark.parametrize(
    'shift,bpm,trend,hop', [(0, 112, -1, 0.01), (-8, 76, 1, 0.008), (3, 137, -1, 0.0125)]
)
def test_unscored_call_is_one_reversible_rhythm_only_event(shift, bpm, trend, hop):
    from server.vocal_calls import recover_calls

    args = example(shift=shift, bpm=bpm, trend=trend, hop=hop)
    before = deepcopy(args[:2])
    notes, timing, found = recover_calls(*args)
    assert len(notes) == len(timing) == 3 and len(found) == 1
    assert args[:2] == before and notes[::2] == before[0] and timing[::2] == before[1]
    n, r = notes[1], timing[1]
    assert n['id'] == r['noteId'] == found[0]['noteId']
    assert n['vocalDelivery'] == 'spoken' and n['origin'] == 'transcribed'
    assert abs(n['midi'] - 63 - shift - trend * 2.7) <= 1 and not n.get('lyric')
    assert n['start'] == 3 and 0 < n['duration'] <= 1.5
    assert r['sourceIds'] == [] and r['recoveredFrom'] == 'spoken-contour'
    assert r['sourceStartSeconds'] == pytest.approx(3 * 60 / bpm - 0.1 + 0.018, abs=0.02)
    assert r['sourceEndSeconds'] - r['sourceStartSeconds'] == pytest.approx(0.44, abs=0.025)
    assert r['scoreStartSeconds'] == pytest.approx(3 * 60 / bpm - 0.1)
    assert recover_calls(notes, timing, *args[2:]) == (notes, timing, [])


@pytest.mark.parametrize(
    'problem',
    [
        'held',
        'landing',
        'two notes',
        'scoop',
        'legato',
        'silent',
        'wrong branch',
        'late',
        'weak',
        'dropout',
        'stationary',
        'whistle',
        'occupied',
        'written',
        'connected',
        'unreliable',
        'score collision',
        'real collision',
        'lyric',
        'upper octave only',
        'flicker',
        'held behind attack',
        'unreliable pickup',
        'stale',
        'broken witness',
        'invalid grid',
    ],
)
def test_never_invent_a_response_or_steal_a_rest(problem):
    from server.vocal_calls import recover_calls

    args = example(problem)
    before = deepcopy(args[:2])
    assert recover_calls(*args) == (*before, [])
