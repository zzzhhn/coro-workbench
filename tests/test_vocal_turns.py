"""Short vocal gestures over a different singer's sustained vowel."""
from types import SimpleNamespace

import numpy as np
import pytest

from server import vocal_articulation as articulation, vocal_inflection, vocal_syllables
from server.vocal_grid import MIX, LEAD, BACKING
from server.vocal_sequence import Line, _connected


def grid(step):
    shape = (3, 24)
    t = np.arange(shape[1])*step
    return SimpleNamespace(t=t, step=step, shift=.02, raw=np.zeros(shape),
                           peak=np.tile(t, (3, 1))+.01, voiced=np.zeros((*shape, 12)),
                           activity=np.zeros(shape), novel=np.zeros(shape), curve=np.zeros((*shape, 6)),
                           witnesses=lambda *_: ())


@pytest.mark.parametrize('step,base', [(.11, 51), (.165, 67)])
@pytest.mark.parametrize('attack', [False, True])
@pytest.mark.parametrize('case', ['confirmed', 'slide', 'masked', 'single', 'different word', 'stale', 'linked'])
def test_matching_short_endings_still_need_local_carriers_and_a_separate_attack(step, base, attack, case):
    f = grid(step)
    notes, clock = [], []
    peers = np.full((len(f.t), 1), -1)
    costs = np.full_like(peers, np.inf, dtype=float)
    for i, side in [(3, LEAD), (19, BACKING)]:
        for k, length in [(i-2, 1), (i-1, 1), (i, 2), (i+2, 1)]:
            key = 'n' + str(k)
            notes.append(dict(id=key, start=k/4, duration=length/4, midi=base + (3 if k > i else 0)))
            clock.append(dict(noteId=key, sourceStartSeconds=f.t[k], sourceEndSeconds=f.t[k+length],
                              scoreStartSeconds=f.t[k], scoreEndSeconds=f.t[k+length], sourceIds=[key]))
        f.raw[:2, i] = base
        f.voiced[:, i] = base
        f.voiced[side, i+1, :5] = base
        f.curve[MIX, i+1, 5] = -7
        f.activity[MIX, i+2] = 15
        if attack:
            f.activity[MIX, i+1] = 12
            f.novel[side, i+1] = 7
            f.novel[MIX, i+1] = 11
            f.curve[MIX, i+1, 1] = 4
        peers[i, 0], costs[i, 0] = 22-i, 4.5
    if case == 'slide':
        f.voiced[:2, 20] = base + np.linspace(-.2, .3, 12)
    if case == 'masked':
        f.raw[:2, 20] = base+4
        f.voiced[:, 20] = base+4
    if case == 'single':
        f.raw[:, 19] = 0
    if case == 'different word':
        notes[-1]['midi'] += 2
    if case == 'stale':
        costs[:] = 12
    if case == 'linked':
        notes[-3]['slurTo'] = notes[-2]['id']
    f.core = np.median(f.voiced, axis=2)
    line = Line(notes)
    articulation.repeated_endings(f, line, peers, costs)
    output, timing, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in clock})
    if case != 'confirmed':
        assert output == notes
        return
    assert all(line.slots[i].end == i+1 for i in [3, 19])
    assert len(output) == len(notes) + 2 * attack
    if attack:
        assert line.slots[4].midi == line.slots[20].midi == base
        # The consonant is new, but the measured release still belongs to the original vowel.
        assert timing[3]['onsetEvidence'] == 'spectral' and timing[3]['releaseEvidence'] == 'decoder'
        assert timing[3]['sourceIds'] == ['n3'] and timing[3]['sourceEndSeconds'] == clock[2]['sourceEndSeconds']
        assert timing[2]['sourceEndSeconds'] == timing[3]['sourceStartSeconds']
    else:
        assert timing[2]['sourceEndSeconds'] == clock[2]['sourceEndSeconds']


def inflected_word(step, pitches, slots):
    f = grid(step)
    notes, rows = [], []
    for i, p, duration in zip((2, 4, 4+slots), pitches, (2, slots, 2)):
        key = 'word-'+str(i)
        notes.append(dict(id=key, start=i/4, duration=duration/4, midi=p))
        rows.append(dict(noteId=key, sourceIds=[key], sourceStartSeconds=f.t[i]+.01,
                         sourceEndSeconds=f.t[i+duration]-.02))
        f.voiced[:2, i:i+duration] = p
        f.raw[:2, i] = p
        f.activity[:2, i] = 12
        f.novel[:2, i] = 10
    return f, notes, rows


@pytest.mark.parametrize('base,step,d', [(53, .16, 1), (68, .11, -1)])
@pytest.mark.parametrize('shape', ['passing', 'turn', 'neighbour'])
def test_written_pitch_tracks_a_short_accent_without_splitting_the_glide(base, step, d, shape):
    prior = {'passing': base-d*2, 'turn': base+d, 'neighbour': base}[shape]
    f, notes, rows = inflected_word(step, (prior, base, base+d*2), 2 if shape == 'neighbour' else 1)
    if shape == 'neighbour':
        d = -d
        f.voiced[:2, 4] = base-d + np.linspace(-.2, .3, 12)
        f.voiced[:2, 5, 6:] = 0
        f.curve[:2, 5, 5] = -5
    else:
        f.voiced[:2, 4] = base + d*np.r_[[-1]*4, np.linspace(-.8, shape == 'turn', 4), [shape == 'turn']*4]
        f.raw[:2, 4] = base - (d*.4 if shape == 'passing' else 0)
    f.core = np.median(f.voiced, axis=2)

    def run(protect=False):
        line = Line(notes)
        vocal_inflection.boundaries(f, line, rows, {notes[1]['id']} if protect else set())
        output, timing, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
        assert [(r['sourceStartSeconds'], r['sourceEndSeconds']) for r in timing] == [
            (r['sourceStartSeconds'], r['sourceEndSeconds']) for r in rows]
        return output

    assert run() == [notes[0], dict(notes[1], midi=base-d), notes[2]]
    assert run(True) == notes
    # The other singer stays on a settled target. A mixed bend alone is insufficient.
    f.voiced[LEAD, 4:6] = base
    assert run() == notes


@pytest.mark.parametrize('carry', [LEAD, BACKING])
@pytest.mark.parametrize('lost', [True, False])
def test_only_the_active_singers_fading_vowel_can_move_a_word_boundary(carry, lost):
    f, notes, rows = inflected_word(.125, (63, 63, 66), 4)
    f.raw[carry, 4] = 63
    f.voiced[carry, 4:7] = 63
    f.voiced[[MIX, carry], 7] = 0
    f.curve[[MIX, carry], 4:7, 4] = -15
    f.curve[[MIX, carry], 7, 5] = -6
    f.core = np.median(f.voiced, axis=2)

    def run():
        line = Line(notes)
        if lost:
            line.slots[4].end = 6
            line.slots[4].reason = 'vowel-release'
        vocal_inflection.boundaries(f, line, rows, set())
        _, timing, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
        assert timing[1]['sourceEndSeconds'] == rows[1]['sourceEndSeconds']
        return line.slots[4].end

    assert run() == 7
    original = 6 if lost else 8
    f.raw[MIX, 7] = 64
    assert run() == original
    f.raw[MIX, 7] = 0
    f.voiced[carry, 7] = 63
    assert run() == original
    f.voiced[carry, 7] = 0
    f.curve[carry, 7, 5] = 1
    assert run() == original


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


@pytest.mark.parametrize('issue', ['', 'breath', 'backing', 'voiced', 'overlap', 'music', 'single attack'])
def test_a_percussive_pickup_needs_its_own_onset_and_an_established_spoken_phrase(issue):
    f = grid(.13)
    notes = [dict(id='prior', midi=50, start=.25, duration=.5)]
    notes += [dict(id=str(j), midi=58+j, start=(9+j)/4, duration=.25, vocalDelivery='spoken') for j in range(4)]
    rows = [dict(noteId=n['id'], sourceIds=[n['id']], sourceStartSeconds=f.t[round(n['start']*4)],
                 sourceEndSeconds=f.t[round((n['start']+n['duration'])*4)]) for n in notes]
    f.novel[:2, 8:10] = 10
    f.activity[:2, 8:10] = 17
    f.curve[:2, 8, 1] = 12
    f.curve[BACKING, 8, 5] = -30
    f.voiced[:2, 9] = 58
    if issue == 'breath':
        f.curve[LEAD, 8, 1] = 1
    if issue == 'backing':
        f.activity[BACKING, 8] = 20
    if issue == 'voiced':
        f.voiced[MIX, 8] = 58
    if issue == 'overlap':
        rows[0]['sourceEndSeconds'] = f.t[8]+.01
    if issue == 'music':
        del notes[3]['vocalDelivery']
    if issue == 'single attack':
        f.novel[LEAD, 9] = 1
    f.core = f.voiced[:, :, 0].copy()
    line = Line(notes)
    articulation.spoken_pickups(f, line, rows)
    if issue:
        assert 8 not in line.slots
        return
    revised, clock, changes = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
    assert len(revised) == 6 and revised[1]['vocalDelivery'] == 'spoken'
    assert clock[1]['sourceIds'] == [] and clock[1]['sourceStartSeconds'] == f.peak[MIX, 8]
    assert clock[1]['sourceEndSeconds'] <= clock[2]['sourceStartSeconds']
    assert changes[0]['reason'] == 'spoken-pickup'


@pytest.mark.parametrize('case', ['held', 'scoop', 'weak', 'different', 'slur', 'delayed'])
def test_soft_step_needs_two_settled_centres_and_two_synchronous_tracks(case):
    from server.vocal_sequence import _steps

    f = grid(.13)
    notes = [dict(id=str(j), start=j/4, duration=.5 if j == 6 else .25, midi=67) for j in range(3, 12) if j != 7]
    f.voiced[:2, 6] = 66
    f.voiced[:2, 7] = 67
    f.core = f.voiced[:, :, 0].copy()
    f.activity[:2, 7] = 5
    f.novel[:2, 7] = 6
    f.raw[:2, 6] = 66.5
    if case == 'scoop':
        f.voiced[:2, 6] = np.linspace(65.4, 66.6, 12)
    if case == 'different':
        f.voiced[LEAD, 7] = 69
    if case == 'weak':
        f.activity[MIX, 7] = 1
    if case == 'slur':
        notes[1]['slurTo'] = '8'
    if case == 'delayed':
        f.peak[LEAD, 7] += .07
    line = Line(notes)
    _steps(f, line)
    if case == 'held':
        assert [(line.slots[j].midi, line.slots[j].end) for j in (6, 7)] == [(66, 7), (67, 8)]
    else:
        assert 7 not in line.slots and line.slots[6].end == 8


@pytest.mark.parametrize('case', ['step', 'tied', 'late', 'no lead', 'no gate', 'other note', 'different tail'])
def test_a_gap_in_a_shortened_mixed_vowel_still_requires_an_isolated_note(case):
    f = grid(.125)
    notes = [dict(id='first', start=1., midi=56, duration=1.), dict(id='last', start=2., midi=60, duration=1.)]
    rows = [dict(noteId=n['id'], sourceIds=[n['id']], sourceStartSeconds=n['start']*.5,
                 sourceEndSeconds=n['start']*.5+.5) for n in notes]
    f.voiced[:2, 5] = 56
    f.voiced[:2, 6] = 57
    f.raw[LEAD, 6] = 57
    f.core = f.voiced[:, :, 0].copy()
    f.novel[:2, 6] = 9
    witness = dict(start=f.t[6]+.01, end=f.t[8]-.01, midiFloat=57)
    f.witnesses = lambda slot, *_: [('lead-9', witness)] if slot == 6 and case != 'no gate' else []
    if case == 'tied':
        notes[0]['tieTo'] = 'last'
    if case == 'late':
        witness['start'] += .08
    if case == 'no lead':
        f.voiced[LEAD, 6] = 0
    if case == 'other note':
        f.raw[MIX, 7] = 59
    if case == 'different tail':
        rows[0]['sourceEndSeconds'] = f.t[6]
    line = Line(notes)
    if case != 'tied':
        line.put(4, 56, 6, 'vowel-release')
    articulation.close_phrases(f, line, rows)
    if case != 'step':
        assert 6 not in line.slots
        return
    revised, timing, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
    assert [n['midi'] for n in revised] == [56, 57, 60]
    assert timing[1]['sourceIds'] == ['lead-9'] and timing[1]['sourceEndSeconds'] == witness['end']
    assert timing[0]['sourceEndSeconds'] == timing[1]['sourceStartSeconds'] == witness['start']


@pytest.mark.parametrize('shorten', [True, False])
@pytest.mark.parametrize('case', ['match', 'slur', 'new gate', 'no evidence', 'stale'])
def test_short_vowel_releases_need_both_voicing_and_an_independent_clock(shorten, case):
    f = grid(.14)
    length = 2 if shorten else 1
    notes = [dict(id='head', start=1, midi=60, duration=length/4),
             dict(id='next', start=(5+length)/4, midi=62, duration=.25)]
    t = f.t[4]
    rows = [dict(noteId='head', sourceIds=['word'], sourceStartSeconds=t,
                 sourceEndSeconds=t+(.15 if shorten else .28))]
    f.voiced[:2, 4] = 60
    f.voiced[:2, 5, :2] = 0 if shorten else 60
    witness = dict(start=t, end=t+.28, midiFloat=60.1)
    f.witnesses = lambda *_: [('lead-2', witness)]
    if case == 'slur':
        notes[0]['slurTo'] = 'next'
    if case == 'new gate':
        f.raw[LEAD, 5] = 60
    if case == 'no evidence':
        f.voiced[LEAD, 4] = 0
    if case == 'stale':
        rows[0]['sourceStartSeconds'] -= .2
    line = Line(notes)
    articulation.close_phrases(f, line, rows)
    assert line.slots[4].end == 4 + (3-length if case == 'match' else length)


@pytest.mark.parametrize('step,base,tip,delay', [(.11, 51, 55, 0), (.18, 67, 64, 1)])
@pytest.mark.parametrize('case', ['glide', 'abrupt', 'breath', 'separate', 'solo', 'linked', 'new word', 'mismatch'])
def test_a_glide_into_one_word_can_settle_after_the_decoder_attack(step, base, tip, delay, case):
    f = grid(step)
    i = 9
    notes = [dict(id='a', midi=base, start=(i-1)/4, duration=.25),
             dict(id='b', midi=tip, start=(i+delay)/4, duration=(3-delay)/4)]
    t = f.t[i] + .4*step
    rows = [dict(noteId=k, sourceIds=[k], sourceStartSeconds=s, sourceEndSeconds=e)
            for k, s, e in [('a', f.t[i-1], t), ('b', t, f.t[i+3])]]
    f.raw[MIX, i-1:i+1] = [base, tip]
    f.activity[MIX, i] = 11
    f.novel[MIX, i] = 4
    f.raw[BACKING, i+1] = tip
    for track in (MIX, BACKING):
        f.voiced[track, i-1:i+1] = base
        f.voiced[track, i+1] = np.r_[[base]*3, np.linspace(base, tip, 6), [tip]*3]
    if case == 'abrupt':
        f.voiced[:, i+1, :6] = base
        f.voiced[:, i+1, 6:] = tip
    if case == 'breath':
        f.voiced[:, i+1, 5] = 0
    if case == 'separate':
        f.raw[MIX, i+1] = tip
    if case == 'solo':
        f.voiced[BACKING] = 0
    if case == 'linked':
        notes[0]['tieTo'] = 'b'
    if case == 'new word':
        f.novel[MIX, i] = 12
    if case == 'mismatch':
        f.raw[BACKING, i+1] = tip+2
    line = Line(notes)
    articulation.delayed_glides(f, line)
    f.core = np.median(f.voiced, axis=2)
    out, times, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
    if case != 'glide':
        assert out == notes and times == rows
        return
    assert [(n['id'], n['start'], n['duration']) for n in out] == [('a', 2, .5), ('b', 2.5, .5)]
    assert times[0]['sourceEndSeconds'] == times[1]['sourceStartSeconds'] == t
    assert times[1]['sourceEndSeconds'] == f.t[i+3]


@pytest.mark.parametrize('short,step', [(True, .12), (False, .19)])
@pytest.mark.parametrize('case', ['clear', 'syncopation', 'new word', 'linked', 'noise', 'one contour'])
def test_metrical_landing_preserves_the_measured_attack_and_release(short, step, case):
    f = grid(step)
    a, b = (55, 59) if short else (66, 63)
    i = 7
    end = i + (2 if short else 4)
    f.raw[:2, i] = b
    f.activity[:2, i] = 17
    f.curve[:2, i, 4] = 12
    f.voiced[:2, i, :6] = a
    f.voiced[:2, i, -3:] = b
    f.voiced[:2, i+1:end+1] = b
    notes = [dict(id='a', midi=a, start=1, duration=.75),
             dict(id='b', midi=b, start=i/4, duration=(end-i)/4)]
    t = f.t[i] + step*.56
    release = f.t[end] if short else f.t[end+1]
    rows = [dict(noteId=k, sourceIds=[k], sourceStartSeconds=s, sourceEndSeconds=e)
            for k, s, e in [('a', f.t[4], t), ('b', t, release)]]
    if case == 'syncopation':
        f.voiced[:2, i] = b
    if case == 'new word':
        f.raw[LEAD, i+1] = b
    if case == 'linked':
        notes[0]['slurTo'] = 'b'
    if case == 'noise':
        f.voiced[:2, i+1] = 0
    if case == 'one contour':
        f.voiced[LEAD, i] = 0
    f.core = np.median(f.voiced, axis=2)
    line = Line(notes)
    articulation.settled_landings(f, line, rows)
    if case != 'clear':
        assert [(x.start, x.end) for x in line.ordered()] == [(4, i), (i, end)]
        return
    out, times, _ = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
    assert [n['id'] for n in out] == ['a', 'b']
    assert [(n['start'], n['duration']) for n in out] == [(1, 1), (2, .25 if short else 1)]
    assert times[0]['sourceEndSeconds'] == times[1]['sourceStartSeconds'] == t
    assert times[1]['sourceEndSeconds'] == release
    assert times[1]['scoreStartSeconds'] == f.t[8]


@pytest.mark.parametrize('direction', [1, -1])
@pytest.mark.parametrize('case', ['clear', 'gap', 'restart', 'no partner', 'detached', 'legato', 'unsteady'])
def test_an_attacked_returning_slide_requires_two_synchronised_observations(direction, case):
    f = grid(.16)
    base, tip = 62, 62+direction*4
    notes = [dict(id=k, start=i/4, duration=.5, midi=base) for k, i in [('a', 2), ('b', 6)]]
    rows = [dict(noteId=k, sourceIds=[k], sourceStartSeconds=f.t[i], sourceEndSeconds=f.t[i+2])
            for k, i in [('a', 2), ('b', 6)]]
    f.raw[MIX, [2, 4, 6]] = base, tip, base
    f.activity[:, 4] = f.novel[:, 4] = 12
    for side in [MIX, BACKING]:
        f.voiced[side, 4:6] = np.linspace(base, tip, 24).reshape(2, 12)
    hits = [(k, dict(start=f.t[4], end=f.t[6], midiFloat=tip)) for k in ('game-9', 'backing-1')]
    f.witnesses = lambda i, p, _: hits if (i, p) == (4, tip) else []
    if case == 'gap':
        f.voiced[:2, 4] = 0
    if case == 'restart':
        f.raw[BACKING, 5] = tip
    if case == 'no partner':
        hits.pop()
    if case == 'detached':
        hits[1][1]['start'] += .08
    if case == 'legato':
        notes[0]['slurTo'] = 'b'
    if case == 'unsteady':
        f.voiced[BACKING, 5, 4] += 2
    f.core = np.median(f.voiced, axis=2)
    line = Line(notes)
    articulation.close_phrases(f, line, rows)
    if case != 'clear':
        assert list(line.slots) == [2, 6]
        return
    out, times, changes = vocal_syllables._emit(f, line, {n['id']: n for n in notes}, {r['noteId']: r for r in rows})
    assert [n['midi'] for n in out] == [base, base+direction*2, base]
    assert times[1]['sourceIds'] == ['game-9']
    assert times[1]['sourceEndSeconds'] == times[2]['sourceStartSeconds']
    assert changes[0]['rawAttacks'] == ['game-9', 'backing-1']


@pytest.mark.parametrize('case', ['steady', 'second gate', 'new consonant', 'interruption'])
def test_one_decoder_restarting_a_steady_pitch_does_not_create_a_stutter(case):
    f = grid(.13)
    f.voiced[:2, 1:4] = 52
    f.raw[MIX, 3] = 52
    f.novel[:2, 3] = 7
    f.activity[:2, 3] = 2.4
    if case == 'second gate':
        f.raw[LEAD, 3] = 52
    if case == 'new consonant':
        f.curve[LEAD, 3, 1] = 9
    if case == 'interruption':
        f.voiced[LEAD, 3, :6] = 0
    line = Line([dict(id='one', start=.25, duration=.5, midi=52), dict(id='two', start=.75, duration=.25, midi=52)])
    _connected(f, line)
    assert len(line.slots) == (1 if case == 'steady' else 2)
    if case == 'steady':
        assert line.slots[1].end == 4 and line.joined == {'one': 'two'}


@pytest.mark.parametrize('case', ['unvoiced', 'partner', 'no decay', 'no restart'])
def test_only_a_quiet_unpitched_consonant_can_shorten_a_dotted_eighth(case):
    f = grid(.125)
    f.voiced[:2, 1] = 66
    f.curve[:2, 3, 5] = -12
    f.activity[:2, 4] = 15
    if case == 'partner':
        f.voiced[BACKING, 2:4] = 66
    if case == 'no decay':
        f.curve[LEAD, 3, 5] = -3
    if case == 'no restart':
        f.activity[MIX, 4] = 0
    line = Line([dict(id='a', start=.25, duration=.75, midi=66), dict(id='b', start=1, duration=.5, midi=68)])
    articulation._releases(f, line)
    assert line.slots[1].end == (3 if case == 'unvoiced' else 4)


@pytest.mark.parametrize('case', ['covered', 'early', 'reattack', 'wrong voice'])
def test_a_louder_singer_can_cover_the_release_of_a_recovered_word(case):
    f = grid(.14)
    f.raw[:, 4] = [56, 63, 56]
    f.raw[LEAD, 5] = 64
    f.raw[[MIX, BACKING], 6] = 56
    f.voiced[[MIX, BACKING], 4] = 56
    f.voiced[:2, 5] = 64
    hits = [(k, dict(start=f.t[4], end=f.t[6])) for k in ('game-2', 'backing-2')]
    f.witnesses = lambda *_: hits
    if case == 'early':
        hits[1][1]['end'] = f.t[5]
    if case == 'reattack':
        f.raw[BACKING, 5] = 56
    if case == 'wrong voice':
        f.voiced[LEAD, 5] = 69
    f.core = np.median(f.voiced, axis=2)
    line = Line([dict(id='next', start=1.5, duration=.5, midi=56)])
    line.put(4, 56, 5, 'attack')
    articulation._releases(f, line)
    assert line.slots[4].end == (6 if case == 'covered' else 5)
    assert bool(line.fragments) == (case == 'covered')
