"""A short passage between two high notes is not necessarily a high voice."""
from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf

from server.vocal_registers import short_replies, record


def phrase(folder, issue='', root=56, step=.4):
    """Detuned low pad, clear centre and two measured phrase boundaries."""
    rate = 16000
    t = np.arange(rate * 6) / rate
    left = np.zeros_like(t)
    right = np.zeros_like(t)
    answer = [root, root + 2, root + 1, root, root + 2]
    if issue == 'repeated':
        answer = [root] * 5
    notes, clocks = [], []
    stamps = np.arange(600) / 100
    f0 = np.zeros_like(stamps)
    cursor = .12
    for k, midi in enumerate([root + 12] + answer + [root + 11]):
        span = .8 if k in (0, 6) else step
        end = cursor + span
        key = f'auto-{k}'
        notes.append(dict(id=key, start=2*cursor, duration=2*span, midi=midi, origin='transcribed'))
        clocks.append(dict(noteId=key, sourceStartSeconds=cursor, sourceEndSeconds=end,
                           sourceIds=[str(k)], fallback=False))
        hz = 440 * 2**((midi - 69) / 12)
        if k in (0, 6) and not (issue == 'no return' and k == 6):
            f0[(stamps >= cursor) & (stamps < end)] = hz
        sl = (t >= cursor) & (t < end)
        phase = t[sl]*hz*2*np.pi
        high = phase * 2**(.14/12)
        front = .18*np.sin(high*2) + .095*np.sin(high*4) + .06*np.sin(high*6)
        side = .115*np.sin(phase) + .067*np.sin(phase*3) + .032*np.sin(phase*5)
        if issue == 'single' or (issue == 'hole' and k == 3):
            front = side
            side = 0.
        if issue == 'bright unison':
            front += .055*np.sin(high) + .039*np.sin(high*3) + .018*np.sin(high*5)
        if issue == 'reverse':
            front, side = side, front
        if issue == 'same pitch motion':
            front = .19*np.sin(2*phase) + .07*np.sin(phase*4)
        left[sl], right[sl] = front+side, front-.65*side
        cursor = end+.04
    both = np.column_stack((left, right))
    sf.write(folder/'stem-vocals.wav', left if issue == 'mono' else both, rate)
    sf.write(folder/'analysis.wav', np.zeros_like(both) if issue == 'no mix' else both, rate)
    return notes, clocks, dict(time=stamps, f0=f0, activation=np.ones_like(f0))


@pytest.mark.parametrize('root,step', [(51, .44), (56, .28), (60, .36)])
def test_recorded_centre_returns_without_the_two_spurious_octave_jumps(tmp_path, root, step):
    notes, clock, mixed = phrase(tmp_path, root=root, step=step)
    original = deepcopy((notes, clock))
    audit = dict(pairs=[], changes=[])
    out = short_replies(tmp_path, notes, clock, mixed, audit, lambda: None)
    assert (notes, clock) == original
    assert out == [notes[0], *[dict(n, midi=n['midi']+12) for n in notes[1:-1]], notes[-1]]
    assert len(audit['changes']) == 5
    assert audit['shortReplies'][0]['notes'] == [n['id'] for n in notes[1:-1]]
    before = dict(events=[dict(noteId=n['id'], midi=n['midi']) for n in notes])
    proof = dict(phraseRecovery=before)
    record(proof, audit)
    assert [e['midi'] for e in proof['phraseRecovery']['events']] == [n['midi'] for n in out]
    assert 'beforeRegisterMidi' not in before['events'][2]


@pytest.mark.parametrize('barrier', [
    'repeated', 'no return', 'no mix', 'single', 'reverse', 'bright unison', 'hole',
    'same pitch motion', 'mono', 'word', 'held', 'reviewed', 'bad clock', 'spoken',
    'no anchor', 'already resolved', 'guide',
])
def test_never_raise_part_of_a_phrase_or_a_shared_harmonic(tmp_path, barrier):
    notes, clock, mixed = phrase(tmp_path, barrier)
    audit = dict(pairs=[], changes=[])
    if barrier == 'word':
        clock[2]['wordId'] = 'one'
    if barrier == 'held':
        notes[0]['tieTo'] = notes[1]['id']
    if barrier == 'reviewed':
        notes[3]['locked'] = True
    if barrier == 'bad clock':
        clock[4]['noteId'] = clock[3]['noteId']
    if barrier == 'spoken':
        notes[4]['vocalDelivery'] = 'spoken'
    if barrier == 'no anchor':
        notes[-1]['midi'] -= 12
    if barrier == 'already resolved':
        audit['changes'].append(dict(noteId=notes[3]['id'], before=44, after=56))
    if barrier == 'guide':
        notes[2]['origin'] = 'manual'
    original = deepcopy((notes, clock, audit))
    assert short_replies(tmp_path, notes, clock, mixed, audit, lambda: None) == original[0]
    assert (notes, clock, audit) == original
