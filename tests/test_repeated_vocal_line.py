"""A repeated tune underneath an ad lib can be the foreground on either register."""
from copy import deepcopy

import numpy as np
import pytest

from server.refrain import reconcile_refrain


def performance(*, shift=0, beat=.45, swap=False, repeats=4, issue=None, forward=False):
    duration = (repeats+3)*4*beat
    t = np.arange(0, duration, .01)
    main, feature = np.zeros_like(t), np.zeros_like(t)
    levels = [np.full(len(t), power) for power in (.03,.12,.15)]
    a, b, c, back = ([],[]), ([],[]), ([],[]), []
    turn = [0, .5, 1.25, 1.75, 2.25, 3, 3.5]
    pitches = [0,0,3,0,0,2,0]
    if issue == 'pedal':
        pitches = [0]*len(turn)

    def push(line, prefix, at, until, midi):
        name = prefix+str(len(line[0]))
        line[0].append(dict(id=name, midi=midi, start=at, duration=until-at, origin='transcribed'))
        line[1].append(dict(noteId=name, sourceIds=[name], sourceStartSeconds=at*beat,
                            sourceEndSeconds=until*beat, fallback=False))
        return name

    for bar in range(repeats+2):
        exposed = (bar < 2) if forward else (bar >= repeats)
        if issue == 'no-entry':
            exposed = False
        for i, (offset, pitch) in enumerate(zip(turn,pitches)):
            at = bar*4 + offset
            end = bar*4 + (turn[i+1] if i+1 < len(turn) else 4)
            m = 64 + shift + pitch
            if issue == 'other-song' and exposed:
                m += 5
            # Preserve a real one-time variation instead of copying the witness.
            if not exposed and bar == 2 and i == 2 and issue!='pedal':
                m -= 1
            partner = m if exposed else 64 + shift + (-7 if swap else 9) + i%2
            active = (t >= at*beat) & (t < end*beat)
            if exposed:
                levels[0][active] = .115
            main[active] = m
            feature[active] = partner
            push(a,'a',at,end,m)
            push(c,'c',at,end,partner)
            push(b,'b',at,end,partner)
            if issue != 'no-backing':
                back.append(dict(start=at*beat,end=end*beat,midi=m))
    if issue == 'harmonic':
        feature = main+12
    if issue == 'bleed':
        feature = main.copy()
    if issue == 'gone':
        feature[:] = 0
    if issue == 'parallel':
        feature = main+4
    if issue == 'speak':
        b[0][12]['vocalDelivery'] = 'spoken'
    if issue == 'tie':
        b[0][0]['tieTo'] = b[0][1]['id']
    if issue == 'wrong-clock':
        b[1][7]['sourceStartSeconds'] = 0.
    if issue == 'lyric':
        b[0][0]['lyric'] = 'boo'
    def curve(y):
        return dict(time=t, f0=np.where(y>0, 440*2**((y-69)/12),0.),activation=np.where(y>0,.96,0))
    return (a,b,c,back,curve(main),*levels,beat),curve(feature)


@pytest.mark.parametrize('shift,beat,low,forward', [(0,.45,False,False), (-6,.74,True,False), (4,.39,False,True)])
def test_repeated_line_requires_an_exposed_witness_and_uses_its_own_attacks(shift,beat,low,forward):
    args, other = performance(shift=shift,beat=beat,swap=low,forward=forward)
    mix, selected = args[:2]
    before = deepcopy(selected)
    assert reconcile_refrain(*args) == (*before,[])
    notes,timing,rows = reconcile_refrain(*args, isolated_contour=other)
    assert len(rows) == 1
    assert rows[0]['method'] == 'overlapping-refrain-1'
    assert len(rows[0]['displaced']) == 28
    i,j = (14,42) if forward else (0,28)
    assert notes == before[0][:i] + mix[0][i:j] + before[0][j:]
    assert timing == before[1][:i] + mix[1][i:j] + before[1][j:]
    assert selected == before


@pytest.mark.parametrize('issue', ['pedal','bleed','no-entry','other-song','harmonic','gone',
                                    'parallel','no-backing','wrong-clock','tie','lyric','speak','locked'])
def test_neither_a_repeating_part_nor_a_separators_pitch_is_enough(issue):
    args, other = performance(issue=issue)
    held = {'b12'} if issue=='locked' else set()
    assert reconcile_refrain(*args, isolated_contour=other, protected=held) == (*args[1],[])


def test_one_repeat_and_a_clear_entry_are_not_a_running_pattern():
    args,other = performance(repeats=2)
    assert reconcile_refrain(*args, isolated_contour=other) == (*args[1],[])
