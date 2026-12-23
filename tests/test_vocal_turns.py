"""Short vocal gestures over a different singer's sustained vowel."""
from types import SimpleNamespace

import numpy as np
import pytest

from server import vocal_articulation as articulation, vocal_syllables
from server.vocal_grid import MIX, LEAD, BACKING
from server.vocal_sequence import Line


def grid(step):
    shape = (3, 24)
    t = np.arange(shape[1])*step
    return SimpleNamespace(t=t, step=step, shift=.02, raw=np.zeros(shape),
                           peak=np.tile(t, (3, 1))+.01, voiced=np.zeros((*shape, 12)),
                           activity=np.zeros(shape), novel=np.zeros(shape), curve=np.zeros((*shape, 6)),
                           witnesses=lambda *_: ())


def spoken_cells(step, base):
    f = grid(step)
    notes, clock = [], []
    for k in (2, 6, 10):
        f.voiced[BACKING, k:k+4] = base
        f.voiced[MIX, k+1:k+4] = base
        f.voiced[LEAD, k:k+2] = base+5
        f.voiced[LEAD, k+2] = base+np.linspace(4, 1, 12)
        f.voiced[LEAD, k+3] = base
        f.activity[:2, k:k+4] = 14
        f.novel[LEAD, k:k+4] = 11
        f.curve[LEAD, k+2, 1] = 8
        # The first two beats are spoken. The decoder missed the middle
        # consonant on the last beat, but timed its final syllable correctly.
        seen = [(0, 1, .1, 5), (1, 3, 1.63, 3), (3, 4, 2.85, 0)] if k < 10 else [
            (0, 2, .12, 5), (2, 4, 2.8, 0)]
        for a, b, heard, jump in seen:
            key = f'n{len(notes)}'
            note = dict(id=key, start=(k+a)/4, duration=(b-a)/4, midi=base+jump, origin='transcribed')
            if k < 10:
                note['vocalDelivery'] = 'spoken'
            notes.append(note)
            f.raw[LEAD, k+a] = base+jump
            clock.append(dict(noteId=key, sourceStartSeconds=(k+heard)*step, sourceIds=[key],
                              scoreStartSeconds=f.t[k+a], scoreEndSeconds=f.t[k+b]))
    for row, following in zip(clock, clock[1:]):
        row['sourceEndSeconds'] = following['sourceStartSeconds']
    clock[-1]['sourceEndSeconds'] = f.t[14]
    f.core = np.median(f.voiced, axis=2)
    return f, notes, clock


@pytest.mark.parametrize('step,base', [(.105, 48), (.16, 65)])
def test_repeated_spoken_accents_keep_recorded_attacks_and_add_only_the_missing_one(step, base):
    f, notes, clock = spoken_cells(step, base)
    line = Line(notes)
    articulation.spoken_returns(f, line, clock)
    old = {n['id']: n for n in notes}
    times = {r['noteId']: r for r in clock}
    after, rows, _ = vocal_syllables._emit(f, line, old, times)
    assert [n['start']*4 for n in after] == [2, 4, 5, 6, 8, 9, 10, 12, 13]
    assert all(n['vocalDelivery'] == 'spoken' for n in after)
    assert all(n['midi'] == old[n['id']]['midi'] for n in after if n['id'] in old)
    assert [r['sourceStartSeconds'] for r in rows if r['noteId'] in times] == [r['sourceStartSeconds'] for r in clock]
    assert rows[-2]['onsetEvidence'] == 'spectral' and rows[-2]['sourceIds'] == []
    assert rows[-2]['sourceStartSeconds'] == pytest.approx(f.peak[MIX, 12])
    for left, right in zip(rows, rows[1:]):
        assert left['sourceStartSeconds'] < left['sourceEndSeconds'] <= right['sourceStartSeconds']+1e-6


@pytest.mark.parametrize('case', ['no attack', 'sung', 'slur', 'late', 'unmasked', 'unconfirmed', 'separate word'])
def test_repetition_is_insufficient_to_replace_a_sung_ending(case):
    f, notes, clock = spoken_cells(.13, 57)
    if case == 'no attack':
        f.activity[LEAD, 12] = 0
    elif case == 'sung':
        f.voiced[LEAD, 12:14] = 57
    elif case == 'slur':
        notes[-2]['slurTo'] = notes[-1]['id']
    elif case == 'late':
        f.peak[MIX, 12] = clock[-1]['sourceStartSeconds']-.01
    elif case == 'unmasked':
        f.voiced[BACKING] = 0
    elif case == 'unconfirmed':
        del notes[1]['vocalDelivery']
    else:
        clock[-1]['sourceStartSeconds'] = f.t[12]
    line = Line(notes)
    articulation.spoken_returns(f, line, clock)
    assert [(n.key, n.start, n.spoken) for n in line.ordered() if n.start >= 10] == [('n6', 10, False), ('n7', 12, False)]


@pytest.mark.parametrize('direction', [1, -1])
@pytest.mark.parametrize('case', ['slide', 'attack', 'other singer', 'detached', 'same entrance', 'link', 'landing'])
def test_a_slide_into_a_sustained_partner_can_have_only_one_sung_attack(direction, case):
    f = grid(.13)
    p = 63
    top = p+direction*6
    f.voiced[BACKING, 2:6] = f.voiced[MIX, 2:6] = p
    f.voiced[LEAD, 2:6] = p+direction*np.interp(np.arange(48), [0, 12, 22, 38, 47], [3, 6, 6, 0, 0]).reshape(4, 12)
    f.raw[LEAD, 2] = top
    f.raw[LEAD, 4] = f.raw[MIX, 2] = f.raw[BACKING, 2] = p
    notes = [dict(id='up', start=.5, duration=.5, midi=top), dict(id='down', start=1., duration=.5, midi=p)]
    if case == 'attack':
        f.activity[LEAD, 4] = 16
        f.curve[LEAD, 4, 1] = 9
    elif case == 'other singer':
        f.voiced[BACKING] = 0
    elif case == 'detached':
        f.voiced[LEAD, 4, :5] = 0
    elif case == 'same entrance':
        f.raw[MIX, 4] = p
    elif case == 'link':
        notes[0]['slurTo'] = 'down'
    elif case == 'landing':
        f.voiced[LEAD, 4:] = p
    f.core = np.median(f.voiced, axis=2)
    line = Line(notes)
    articulation.bent_releases(f, line)
    if case != 'slide':
        assert [(n.key, n.midi, n.end) for n in line.ordered()] == [('up', top, 4), ('down', p, 6)]
        return
    clock = {n['id']: dict(noteId=n['id'], sourceIds=[n['id']], sourceStartSeconds=n['start']*.52+.02,
                            sourceEndSeconds=(n['start']+.5)*.52+.02) for n in notes}
    revised, times, changes = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, clock)
    assert len(revised) == 1 and revised[0]['duration'] == 1
    assert 3 <= direction*(revised[0]['midi']-p) <= 4
    assert times[0]['sourceIds'] == ['up', 'down']
    assert times[0]['sourceStartSeconds'] == clock['up']['sourceStartSeconds']
    assert times[0]['sourceEndSeconds'] == clock['down']['sourceEndSeconds']
    assert changes[0]['reason'] == 'bent-release'


@pytest.mark.parametrize('case', ['bend', 'separate attack', 'unison', 'rare', 'short', 'slur'])
def test_pitch_of_a_short_fall_needs_an_independent_vowel_and_the_returning_tone(case):
    f = grid(.12)
    notes = [dict(id=f'n{i}', start=i/2, duration=.5, midi=56 if i == 1 else 57) for i in range(11)]
    f.voiced[LEAD, 2] = np.linspace(57.22, 56.65, 12)
    f.voiced[MIX, 2, -4:] = [56.85, 56.72, 56.55, 56.42]
    f.voiced[:2, 3] = np.linspace(56.25, 55.65, 12)
    f.raw[LEAD, 2] = 56.4
    if case == 'separate attack':
        f.raw[MIX, 2] = 56
    elif case == 'unison':
        f.voiced[MIX, 2] = 56
    elif case == 'rare':
        for n in notes[3:]:
            n['midi'] = 55
    elif case == 'short':
        f.voiced[LEAD, 2, :7] = 0
    elif case == 'slur':
        notes[0]['slurTo'] = notes[2]['id']
    f.core = np.array([[np.median(v[v > 0]) if v.any() else 0. for v in side] for side in f.voiced])
    line = Line(notes)
    articulation._centres(f, line)
    assert line.slots[2].midi == (57 if case == 'bend' else 56)


@pytest.mark.parametrize('case', ['recover', 'stale', 'swell', 'same vowel', 'no pitch', 'early', 'linked', 'protected'])
def test_reopened_attacks_have_disjoint_sources_and_their_actual_releases(case):
    f = grid(.115)
    notes = [dict(id='word', start=.5, duration=.5, midi=66), dict(id='answer', start=1, duration=.5, midi=69)]
    if case == 'linked':
        notes[1]['slurTo'] = 'next'
        notes.append(dict(id='next', start=1.5, duration=.5, midi=67))
    events = [('tone-'+str(i), dict(start=(2+i)*f.step, end=(2+i+.6)*f.step)) for i in range(3)]
    f.witnesses = lambda slot, *_: [events[slot-2]] if 2 <= slot < 5 else []
    f.voiced[:2, 2:5] = 66
    f.voiced[:2, 5] = 69
    f.core = f.voiced[:, :, 0].copy()
    f.raw = f.core.copy()
    f.activity[:2, 2:5] = 16
    f.curve[:2, 2:5, 1] = 8
    f.novel[LEAD, 2:5] = 10
    clock = [dict(noteId='word', sourceIds=[key for key, _ in events], sourceStartSeconds=f.t[2],
                  sourceEndSeconds=4.6*f.step),
             dict(noteId='answer', sourceIds=['response'], sourceStartSeconds=4.65*f.step, sourceEndSeconds=f.t[6])]
    if case == 'stale':
        clock[0]['sourceIds'][1] = 'other'
    if case == 'swell':
        f.curve[LEAD, 3, 1] = .3
    if case == 'same vowel':
        f.novel[:, 3] = 3
    if case == 'no pitch':
        f.voiced[MIX, 3] = 0
    if case == 'early':
        clock[-1]['sourceStartSeconds'] = f.t[4]
    line = Line(notes)
    articulation.reopen_attacks(f, line, clock, {'word'} if case == 'protected' else set())
    if case != 'recover':
        assert not line.fragments and [n.key for n in line.ordered()] == [n['id'] for n in notes]
        return
    revised, rows, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in clock})
    assert [(n['start'], n['midi']) for n in revised] == [(.5, 66), (.75, 66), (1., 66), (1.25, 69)]
    assert [r['sourceIds'] for r in rows] == [['tone-0'], ['tone-1'], ['tone-2'], ['response']]
    assert [r['sourceEndSeconds'] for r in rows[:3]] == [e['end'] for _, e in events]
    assert rows[-1]['sourceStartSeconds'] == clock[-1]['sourceStartSeconds']
