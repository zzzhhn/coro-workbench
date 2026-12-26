"""Exercise detached syllable recovery on synthesized sounds, with no score guide."""
from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from server.short_vowels import recover
from server.storage import Cancelled


def sample(root, barrier='', rate=16000, step=.16):
    start = 6 * step
    x = np.arange(rate*3)/rate-start
    hz = 440 * 2 ** ((60 - 69) / 12)
    phase = 2*np.pi*hz*x
    envelope = np.clip(np.minimum(x, .072-x)/.012, 0, 1)
    first = .16*np.sin(phase)
    if barrier == 'breath':
        first = np.random.default_rng(4).normal(0, .07, len(x))
    elif barrier != 'sine':
        first += .049*np.sin(2*phase) + .021*np.sin(3*phase)
    second = .16*np.sin(2*np.pi*294*x) * np.clip((x-step)/.01, 0, 1)
    signal = first * envelope + second
    if barrier == 'no release':
        signal = first + second
    if barrier == 'no next attack':
        signal = first * envelope
    sf.write(root/'stem-vocals.wav', signal, rate)
    if barrier != 'missing':
        if barrier == 'lead only hears next':
            signal = second
        if barrier == 'disagree':
            signal = .17*(np.sin(phase*1.15)+.3*np.sin(phase*2.3))*envelope + second
        sf.write(root/'stem-lead.wav', signal, rate)
    field = SimpleNamespace(t=np.arange(14)*step, step=step, shift=0., activity=np.full((3,14), 10.),
                            curve=np.full((3,14,6), 6.), core=np.zeros((3,14)), raw=np.zeros((3,14)),
                            peak=np.tile(np.arange(14)*step, (3,1)), voiced=np.zeros((3,14,15)))
    field.voiced[:2, 6, :3] = 60
    notes = [dict(id=str(i), start=s, duration=.50, midi=62, velocity=.8, origin='transcribed')
             for i, s in enumerate([.5, 1.75, 2.25])]
    clock = [dict(noteId=n['id'], sourceStartSeconds=n['start']*4*step, sourceIds=[n['id']],
                  sourceEndSeconds=(n['start']+.50)*4*step, fallback=False) for n in notes]
    return field, notes, clock


@pytest.mark.parametrize('rate,step', [(16000, .16), (44100, .13), (48000, .22)])
def test_distinct_spectral_receipt_does_not_borrow_a_game_event(tmp_path, rate, step):
    field, ns, ts = sample(tmp_path, rate=rate, step=step)
    initial = deepcopy((ns, ts))
    out, clock, moves = recover(tmp_path, field, ns, ts, lambda: None)
    assert len(moves) == 1 and len(out) == len(clock) == 4
    assert (ns, ts) == initial and out[:1]+out[2:] == ns and clock[:1]+clock[2:] == ts
    assert (out[1]['midi'], out[1]['start'], out[1]['duration']) == (60, 1.5, .25)
    assert out[1]['id'] == moves[0]['noteId'] == clock[1]['noteId']
    assert moves[0]['sourceIds'] == clock[1]['sourceIds']
    assert all(k.startswith('peak-') for k in clock[1]['sourceIds'])
    assert clock[1]['onsetEvidence'] == 'spectral'
    assert 6*step == clock[1]['sourceStartSeconds'] < clock[1]['sourceEndSeconds'] < 7*step
    assert recover(tmp_path, field, out, clock, lambda: None) == (out, clock, [])


@pytest.mark.parametrize('barrier', [
    'no release', 'no next attack', 'sine', 'breath', 'disagree', 'missing', 'lead only hears next',
    'guide', 'no early pitch', 'pitch disagrees', 'late peak', 'linked', 'locked', 'spoken',
    'no space', 'existing attack', 'clock overlap', 'different line', 'changed clock',
])
def test_no_insert_into_a_rest_without_acoustic_and_notation_evidence(tmp_path, barrier):
    field, ns, ts = sample(tmp_path, barrier)
    if barrier == 'guide':
        ts[1]['wordId'] = 'user'
    if barrier == 'no early pitch':
        field.voiced[1, 6, :6] = 0
    if barrier == 'pitch disagrees':
        field.voiced[0, 6, :5] = 58
    if barrier == 'late peak':
        field.peak[1, 6] += .05
    if barrier == 'linked':
        ns[0]['slurTo'] = ns[1]['id']
    if barrier == 'locked':
        ns[1]['locked'] = True
    if barrier == 'spoken':
        ns[1]['vocalDelivery'] = 'spoken'
    if barrier == 'no space':
        ns[0]['duration'] = 1.25
    if barrier == 'existing attack':
        field.raw[0, 6] = 60
    if barrier == 'clock overlap':
        ts[0]['sourceEndSeconds'] = .98
    if barrier == 'different line':
        ns[1]['midi'] = 71
    if barrier == 'changed clock':
        ts[1]['fallback'] = True
    original = deepcopy((ns, ts))
    assert recover(tmp_path, field, ns, ts, lambda: None) == (*original, [])
    assert (ns, ts) == original


def test_cancel_before_spectral_check(tmp_path):
    def stop():
        raise Cancelled()
    with pytest.raises(Cancelled):
        recover(tmp_path, *sample(tmp_path), stop)


@pytest.mark.parametrize('problem', ['', 'noise', 'no original', 'pure tone', 'one witness', 'continues',
                                    'isolated only', 'protected', 'slurred', 'no gate', 'same pitch'])
def test_faint_vowel_in_the_decay_requires_its_own_pitch_and_release(tmp_path, problem):
    rate = 16000
    field, ns, ts = sample(tmp_path, rate=rate)
    step = field.step
    field.activity *= 0
    field.core[:2, 3] = 62
    field.voiced *= 0
    field.voiced[:2, 4, :3] = 62
    field.voiced[:2, 4, 5:10] = 66
    ts[0]['sourceEndSeconds'] = 6*step
    t = np.arange(2*rate)/rate - (4*step+.10)
    phase = 2*np.pi*440*2**((66-69)/12)*t
    x = .08*np.sin(phase)
    if problem != 'pure tone':
        x += .028*np.sin(phase*2)
    if problem == 'noise':
        x = np.random.default_rng(11).normal(0, .008, len(t))
    if problem != 'continues':
        x *= np.exp(-(t/.028)**2)
    sf.write(tmp_path/'stem-vocals.wav', x if problem != 'isolated only' else x*0, rate)
    sf.write(tmp_path/'stem-lead.wav', x, rate)
    sf.write(tmp_path/'analysis.wav', x if problem != 'no original' else x*0, rate)
    protected = {ns[0]['id']} if problem == 'protected' else set()
    if problem == 'one witness':
        field.voiced[1, 4] = 0
    if problem == 'slurred':
        ns[0]['slurTo'] = ns[1]['id']
    if problem == 'no gate':
        ts[0]['sourceEndSeconds'] = 4*step
    if problem == 'same pitch':
        field.voiced[:2, 4, 5:10] = 62
    original = deepcopy((ns, ts))
    after, clocks, receipts = recover(tmp_path, field, ns, ts, lambda: None, protected=protected)
    assert (ns, ts) == original
    if problem:
        assert (after, clocks, receipts) == (*original, [])
        return
    assert [n['id'] for n in after if n['id'] in {'0', '1', '2'}] == ['0', '1', '2']
    assert after[1]['midi'] == 66 and after[1]['start'] == 1 and after[1]['duration'] == .25
    assert [after[0], *after[2:]] == ns
    assert clocks[0]['sourceEndSeconds'] == clocks[1]['sourceStartSeconds']
    assert receipts[0]['previousClock'] == ts[0]
