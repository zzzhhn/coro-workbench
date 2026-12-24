"""Transposed singing turns. No recorded performance or reference scores."""
from types import SimpleNamespace

import numpy as np
import pytest

from server.vocal_motifs import resolve
from server.vocal_sequence import Line


def take(pitches, step=.125):
    size = len(pitches)+2
    shape = (3, size)
    f = SimpleNamespace(t=np.arange(size)*step, voiced=np.zeros((*shape, round(step*95))),
                        raw=np.zeros(shape), activity=np.full(shape, 10.), novel=np.full(shape, 8.))
    peers = np.full((size, 3), -1)
    distance = np.full(peers.shape, 4.)
    notes = []
    for i, pitch in enumerate(pitches, start=1):
        if pitch:
            f.voiced[:, i] = f.raw[:, i] = pitch
            notes.append(dict(id=str(i), start=i/4, duration=.25, midi=pitch))
    return f, notes, peers, distance


def run(f, notes, peers, distance):
    line = Line(notes)
    f.core = np.zeros_like(f.raw)
    for side, row in enumerate(f.voiced):
        for i, body in enumerate(row):
            valid = sorted(body[body > 0])
            if len(valid) >= 2:
                f.core[side, i] = valid[len(valid)//2]
    resolve(f, line, peers, distance)
    assert [(q.key, q.start, q.end) for q in line.ordered()] == [
        (n['id'], n['start']*4, (n['start']+n['duration'])*4) for n in notes]
    return [n.midi for n in line.ordered()]


@pytest.mark.parametrize('pitch,step', [(50, .11), (69, .165)])
@pytest.mark.parametrize('mode', ['fragment', 'flat', 'spoken', 'tie', 'chromatic', 'no attack'])
def test_local_dip_needs_a_weak_neighbour_and_distinct_attack(pitch, step, mode):
    cell = [pitch, pitch, pitch+3, pitch+3]
    trial = cell * 4
    trial[9] += 1
    f, notes, peers, costs = take(trial, step)
    if mode != 'flat':
        f.voiced[:, 10] = 0
        f.voiced[:, 10, :3] = pitch + .72
        f.raw[:, 10] = pitch + .7
    if mode == 'spoken':
        notes[9]['vocalDelivery'] = 'spoken'
    if mode == 'tie':
        notes[8]['slurTo'] = notes[10]['id']
    if mode == 'chromatic':
        f.raw[:2, 10] = pitch + 1
        f.voiced[:2, 10, :3] = pitch + 1
    if mode == 'no attack':
        f.activity[:, 10] = 0
    assert run(f, notes, peers, costs) == (cell * 4 if mode == 'fragment' else trial)


@pytest.mark.parametrize('mode', ['scoop', 'steady', 'duplicate', 'different', 'wrong pitch'])
def test_same_melodic_context_requires_two_returns_and_local_attack(mode):
    cell = [53, 55, 58, 62, 61, 64, 62, 55]
    trial = cell * 3
    trial[12] -= 1
    f, notes, peers, costs = take(trial)
    peers[13, :2] = [5, 5 if mode == 'duplicate' else 21]
    f.raw[:2, 13] = 60.5
    if mode != 'steady':
        f.voiced[:2, 13, :4] = [61, 61, 60.8, 60.5]
    if mode == 'different':
        costs[13, 1] = 20
    if mode == 'wrong pitch':
        f.voiced[1, 13] = 65
    assert run(f, notes, peers, costs) == (cell * 3 if mode == 'scoop' else trial)


@pytest.mark.parametrize('mode', ['fall', 'steps', 'continuation', 'unmatched'])
def test_falling_release_is_not_a_new_low_note(mode):
    trial = [65, 59, 0, 60]
    f, notes, peers, costs = take(trial)
    f.voiced[:2, 2] = np.linspace(62, 57, f.voiced.shape[2])
    if mode == 'steps':
        f.voiced[1, 2] = np.rint(f.voiced[1, 2])
    if mode == 'continuation':
        f.voiced[:2, 3] = 57
    if mode == 'unmatched':
        f.voiced[1, 2] += 1
    assert run(f, notes, peers, costs) == [65, 61 if mode == 'fall' else 59, 60]
