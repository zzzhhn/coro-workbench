"""A foreground call returns with detached echoes and a local group answer."""

from copy import deepcopy

import numpy as np
import pytest

from server.refrain import CALL_VERSION, ECHO_VERSION, reconcile_refrain


def statements(beat=0.5, shift=0, change=''):
    t = np.arange(0, 42, 0.01)
    lead, vocal, recording, mixed_f0, solo_f0, other_f0 = [np.zeros_like(t) for _ in range(6)]
    mixed, selected, solo = ([], []), ([], []), ([], [])
    guides = []

    def add(at, pitch, length=0.5, front=True):
        key = f'attack-{at}'
        midi = pitch + shift
        start, end = at * beat, (at + length) * beat
        idx = (t >= start) & (t < end)
        vocal[idx], recording[idx], lead[idx] = 0.12, 0.21, 0.1 if front else 0.005
        mixed_f0[idx] = 440 * 2 ** ((midi - 69) / 12)
        if front:
            solo_f0[idx] = mixed_f0[idx]
        else:
            guides.append(dict(start=start, end=end, midi=midi))
            other_f0[idx] = mixed_f0[idx]
        for line in [mixed, selected, solo] if front else [mixed]:
            line[0].append(
                dict(id=key, start=at, duration=length, midi=midi, velocity=0.7, origin='transcribed')
            )
            line[1].append(
                dict(
                    noteId=key, sourceIds=[key], sourceStartSeconds=start, sourceEndSeconds=end, fallback=False
                )
            )
        return idx

    for i, pitch in enumerate([62, 64, 65]):
        add(2 + i * 0.5, pitch if change != 'no model' else 60)
    for at in [12, 28]:
        add(at, 62, 0.5 if at == 12 else 1, front=False)
        if at == 12:
            add(at + 0.5, 64, front=False)
        add(at + 1, 65, front=False)
        add(at + 1.75, 67, 0.25)
        add(at + 2, 69, 0.375)
        add(at + 3, 69, 0.375, False)
        idx = add(at + 4, 69, 0.375, False)
        if change == 'fade':
            vocal[idx] = 0
        if change == 'solo':
            lead[idx] = vocal[idx]
        if change == 'wrong pitch':
            other_f0[idx] *= 2
        if at == 28 and change == 'missing echo':
            guides.pop()
        if at == 12:
            add(at + 5, 69, 0.25, False)

    def contour(f0):
        return dict(time=t, f0=f0, activation=(f0 > 0) * 1.0)

    return (
        [mixed, selected, solo, guides, contour(mixed_f0), lead, vocal, recording, beat],
        dict(isolated_contour=contour(solo_f0), backing_contour=contour(other_f0)),
    )


@pytest.mark.parametrize('beat,shift', [(0.5, 0), (0.72, -4), (0.44, 2)])
def test_restore_only_the_attacks_in_each_return(beat, shift):
    args, kw = statements(beat, shift)
    old = deepcopy(args[:4])
    notes, clock, edits = reconcile_refrain(*args, **kw)
    assert args[:4] == old
    assert (notes, clock) == args[0]
    assert [(r['method'], len(r['events'])) for r in edits] == [
        (ECHO_VERSION, 3),
        (ECHO_VERSION, 2),
        (CALL_VERSION, 3),
        (CALL_VERSION, 2),
    ]


@pytest.mark.parametrize('change', ['fade', 'solo', 'wrong pitch', 'missing echo'])
def test_reject_an_unconfirmed_repeat(change):
    args, kw = statements(change=change)
    assert reconcile_refrain(*args, **kw) == (*args[1], [])


def test_keep_the_echoes_without_inventing_a_group_call():
    args, kw = statements(change='no model')
    notes, clock, edits = reconcile_refrain(*args, **kw)
    assert [r['method'] for r in edits] == [ECHO_VERSION, ECHO_VERSION]
    assert [n['id'] for n in notes] == [r['noteId'] for r in clock]
    assert all(n['start'] not in (12, 28) for n in notes)
