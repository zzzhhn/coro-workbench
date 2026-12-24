"""Generated signals for joint vocal selection, attack and release timing."""
from copy import deepcopy

import numpy as np
import pytest


def line(rows, prefix):
    notes, clock = [], []
    for i, (at, until, pitch) in enumerate(rows):
        key = f'{prefix}-{i}'
        notes.append(dict(id=key, midi=pitch, start=at*2, duration=(until-at)*2, velocity=.7, origin='transcribed'))
        clock.append(dict(noteId=key, sourceIds=[key], sourceStartSeconds=at, sourceEndSeconds=until, fallback=False))
    return notes, clock


@pytest.mark.parametrize('transpose', [-7, 0, 4])
def test_joint_lead_prefers_sustained_foreground_not_the_loudest_singer(transpose):
    from server.vocal_focus import choose_line
    # A background-only opening, a phrase underneath a louder high harmony,
    # then a breath and two real recurrences of the same note.
    song = [(.5, .98, 62), (1., 1.25, 64), (1.25, 1.5, 65), (2., 2.25, 64), (2.25, 2.5, 64)]
    mixed = [(0., .5, 72), (.5, .98, 62), (1., 1.5, 77), (2., 2.25, 64), (2.25, 2.5, 64)]
    translate = lambda events: [(s,e,p+transpose) for s,e,p in events]
    powers = np.zeros(300)
    midi = np.full(300, np.nan)
    for s,e,p in translate(song):
        powers[round(100*s):round(100*e)] = .08
        midi[round(100*s):round(100*e)] = p
    contour = dict(time=np.arange(300)*.01, f0=440*2**((midi-69)/12), activation=np.isfinite(midi)*1.)
    notes, timing, decisions = choose_line(
        line(translate(mixed), 'game'), line(translate(song), 'focus'), contour, powers, np.full(300,.19),
        dict(bpm=120, offsetSeconds=0))
    assert [n['midi'] for n in notes] == [n[2] for n in translate(song)]
    assert len(timing) == len(notes) == len({n['id'] for n in notes})
    assert [r['noteId'] for r in timing] == [n['id'] for n in notes]
    assert notes[0]['start'] == 1 and notes[-1]['start'] == 4.5
    assert decisions['withheld'] and decisions['foregroundUsed']


def test_unreliable_branch_cannot_erase_singer_or_spoken_rhythm():
    from server.vocal_focus import choose_line
    mixed = line([(.2, .5, 65), (.5, 1., 65), (1., 1.5, 72)], 'game')
    mixed[0][1]['vocalDelivery'] = 'spoken'
    original = deepcopy(mixed)
    alt = line([(.2, 1.5, 63)], 'focus')
    contour = dict(time=np.arange(200)*.01, f0=np.zeros(200), activation=np.zeros(200))
    notes, timing, report = choose_line(mixed, alt, contour, np.zeros(200), np.full(200,.2),
                                         dict(bpm=120, offsetSeconds=0))
    assert (notes, timing) == mixed == original
    assert report['status'] == 'insufficient'


def test_missing_fundamental_needs_context_not_just_a_strong_overtone():
    from server.vocal_focus import _register
    from server.backing_spectrum import BASE, TOP, FPS
    frames = np.zeros((FPS*4, TOP-BASE+1))
    frames[:, 72-BASE] = 1
    notes = [dict(start=i, end=i+1, midi=p, id=str(i), spoken=False) for i,p in enumerate([72,60,72])]
    frames[:, 60-BASE] = .3
    assert not _register(notes, frames)  # low singer with a bright upper partial
    frames[:, 60-BASE] = 0
    assert _register(notes, frames)[0]['after'] == 72
    for n in notes:
        n['midi'] = 60
    assert not _register(notes, frames)


def test_pitch_center_requires_two_stable_contours_and_a_matching_spectrum():
    from server.vocal_focus import _steady_pitches
    from server.backing_spectrum import BASE, TOP, FPS
    frames = np.zeros((FPS*5, TOP-BASE+1))
    frames[:, 61-BASE] = 1
    frames[3*FPS:4*FPS, 63-BASE] = 1
    notes = [dict(start=i, end=i+1, midi=63, id=str(i), spoken=i==4) for i in range(5)]
    a = dict(f0=np.full(500, 440*2**((61-69)/12)), activation=np.ones(500), time=np.arange(500)/100)
    b = deepcopy(a)
    b['f0'][100:200] *= 2**(2/12)
    # A slide, a disagreement, a strong original harmonic and speech survive.
    a['f0'][200:300] *= np.linspace(1., 2**(2/12), 100)
    assert _steady_pitches(notes, frames, [a,b]) == [dict(noteId='0', before=63, after=61)]
    assert [n['midi'] for n in notes] == [61,63,63,63,63]


@pytest.mark.parametrize('root,bpm', [(53, 76), (67, 119), (72, 156)])
def test_two_sung_plateaux_keep_one_articulation_and_exact_anchors(root, bpm):
    from server.vocal_focus import choose_line
    from server.backing_spectrum import BASE, TOP, FPS
    mix = line([(0., .64, root+2), (.8, 1.35, root)], 'mix')
    branch = line([(0., .64, root+2), (.8, 1.35, root)], 'other')
    original = deepcopy(mix)
    t = np.arange(200)/100
    pitches = root + 2*((t >= .21) & (t < .64)) + .29*np.sin(2*np.pi*t*6)
    c = dict(time=t, f0=440*2**((pitches-69)/12), activation=np.ones(len(t)))
    peaks = np.zeros((2*FPS, TOP-BASE+1))
    peaks[:,root-BASE] = 1.
    peaks[round(.2*FPS):round(.64*FPS),root-BASE] = 0.
    peaks[round(.2*FPS):round(.64*FPS),root+2-BASE] = 1.
    notes, timing, audit = choose_line(
        mix, branch, c, .1*np.ones(200), np.zeros(200), dict(bpm=bpm, offsetSeconds=0), peaks, c)
    assert [n['midi'] for n in notes] == [root,root+2,root]
    assert notes[0]['slurTo'] == notes[1]['id']
    assert notes[0]['start']+notes[0]['duration'] == pytest.approx(notes[1]['start'])
    assert timing[0]['sourceEndSeconds'] == timing[1]['sourceStartSeconds'] == pytest.approx(.21)
    assert timing[0]['sourceIds'] == timing[1]['sourceIds']
    assert not any(t['fallback'] for t in timing)
    assert audit['continuousFragments'] == 0
    assert mix == original


def test_slide_speech_disagreement_and_short_grace_do_not_create_new_attacks():
    from server.vocal_focus import _vowel_turns
    from server.backing_spectrum import BASE, TOP, FPS
    times = np.arange(400)/100
    pitch = np.where(times % 1 < .25, 62., 64.)
    pitch[:100] = np.linspace(62., 64., 100)
    pitch[306:325] = 64.
    c = dict(time=times, f0=440*2**((pitch-69)/12), activation=np.ones(len(times)))
    b = deepcopy(c)
    b['f0'][200:225] *= 2**(2/12)
    peaks = np.zeros((FPS*4, TOP-BASE+1))
    peaks[np.arange(len(peaks)), np.round(pitch[::4]).astype(int)-BASE] = 1.
    events = [dict(id=str(i), start=i, end=i+1, midi=64, spoken=i==1) for i in range(4)]
    assert _vowel_turns(events, peaks, [c,b], .6) == (events, [])


def test_release_needs_a_second_recording_proposal_pitch_loss_and_level_drop():
    from server.vocal_focus import _releases
    # Each mixture has the same five onsets. Only the first actually loses
    # both voicing and energy, with a matching earlier release.
    notes = [dict(id=f'a{i}', start=i, end=i+.8, midi=65, spoken=i==4) for i in range(5)]
    shorter = [dict(n, id=f'b{i}', end=i+.35) for i,n in enumerate(notes)]
    shorter[3]['midi'] = 62
    t = np.arange(500)/100
    signal = np.where((t % 1 < .35) | ((t >= 2) & (t < 3)), .12, .004)
    activation = ((t % 1 < .35) | ((t >= 1) & (t < 2))).astype(float)
    curve = dict(time=t, f0=np.full_like(t,349.2), activation=activation)
    original = deepcopy(notes)
    changes = _releases(notes, original+shorter, curve, signal)
    assert changes == [dict(noteId='a0', witness='b0', before=.8, after=.35)]
    assert notes[0]['end'] == .35 and notes[1:] == original[1:]


def test_wobble_on_held_destination_does_not_swallow_or_multiply_initial_turn():
    from server.vocal_focus import _vowel_turns
    from server.backing_spectrum import BASE, TOP, FPS

    t = np.arange(150)/100
    f = np.where(t < .26, 61., 64.)
    f[57:65] += 1.
    f[113:] += np.sin(np.arange(37)*.7)*.96
    c = dict(time=t, f0=440*2**((f-69)/12), activation=np.ones_like(t))
    frames = np.zeros((round(1.5*FPS), TOP-BASE+1))
    frames[np.arange(len(frames)), np.rint(f[::4]).astype(int)-BASE] = 1
    events = [dict(id='long', start=0., end=1.5, midi=64, spoken=False)]
    line, _ = _vowel_turns(events, frames, [c, deepcopy(c)], .56)
    assert [n['midi'] for n in line] == [61, 64]
    assert line[0]['slurTo'] == line[1]['id']
    assert line[0]['end'] == line[1]['start'] == pytest.approx(.26)
    assert line[1]['end'] == 1.5


def test_a_short_vowel_needs_both_matching_neighbors_and_independent_pitch():
    from server.vocal_focus import _steady_pitches
    from server.backing_spectrum import BASE, TOP, FPS

    t = np.arange(300)/100
    f = np.full_like(t, 62.)
    c = dict(time=t, f0=440*2**((f-69)/12), activation=np.where(abs(t-1.5)<.20, 1., 0.))
    frames = np.zeros((3*FPS, TOP-BASE+1))
    frames[:, 62-BASE] = 1.
    notes = [dict(start=i, end=i+1, midi=m, id=str(i), spoken=False) for i,m in enumerate([62,55,62])]
    for end, expected in [(65,55),(62,62)]:
        copy = deepcopy(notes)
        copy[2]['midi'] = end
        _steady_pitches(copy, frames, [c,deepcopy(c)])
        assert [n['midi'] for n in copy] == [62,expected,end]
