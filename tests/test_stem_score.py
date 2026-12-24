"""Only generated signals. None of the production rules know a recording or bar."""
import math
from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf


def tone(y, rate, start, duration, midi, gain=.3, overtone=.35):
    t = np.arange(round(rate * duration)) / rate
    x = t * 2 * np.pi * 440 * 2 ** ((midi - 69) / 12)
    envelope = np.minimum(1., t / .009) * np.minimum(1., (duration - t) / .035)
    sample = gain * envelope * (np.sin(x) + overtone * np.sin(x * 2 + .2) + .14 * np.sin(x * 3))
    y[round(start * rate):round(start * rate) + len(t)] += sample


@pytest.mark.parametrize('tempo,transpose,rate', [(86, -4, 16000), (118, 0, 44100), (154, 5, 22050)])
def test_bass_tracks_fundamental_repeated_attacks_and_rests(tmp_path, tempo, transpose, rate):
    from server.bass_line import track_bass
    unit = 60 / tempo
    y = np.zeros(rate * 10)
    melody = [(1, .75, 35), (2, .75, 35), (3.5, .5, 42), (4., 1.8, 39),
              (8., 1., 32), (9., 1.5, 44), (11., .8, 37)]
    for i, (onset, length, midi) in enumerate(melody):
        tone(y, rate, unit * onset, unit * length, midi + transpose, overtone=1.4 if i % 2 else .15)
    path = tmp_path / 'bass.wav'
    sf.write(path, y, rate)
    events, report = track_bass(path, unit)
    assert [e['midi'] for e in events] == [m + transpose for _, _, m in melody]
    assert max(abs(e['start'] - a * unit) for e, (a, _, _) in zip(events, melody)) < .08
    assert max(abs(e['end'] - (a + d) * unit) for e, (a, d, _) in zip(events, melody)) < .10
    assert all(p['end'] <= n['start'] for p, n in zip(events, events[1:]))
    assert report['status'] == 'measured'


def test_silence_and_noise_do_not_fabricate_a_bass_section(tmp_path):
    from server.bass_line import track_bass
    for y in (np.zeros(80000), np.random.default_rng(2).normal(0, .018, 80000)):
        sf.write(tmp_path/'low.wav', y, 16000)
        assert not track_bass(tmp_path/'low.wav', .6)[0]


def test_drum_gate_requires_local_attacks_and_preserves_real_layers(tmp_path):
    from server.drum_hits import resolve_hits
    rng = np.random.default_rng(42)
    sr = 24000
    x = np.zeros(7 * sr)
    rows = []
    def add(at, pitch):
        rows.append(dict(program=128, isDrum=True, midi=pitch, start=at, end=at+.01))
    for i, level in enumerate([.72, .21, .58, .17, .55, .21, .6, .13]):
        start = 1.5 + .5 * i
        t = np.arange(3600) / sr
        kick = np.sin(2*math.pi*(68*t + 2.5*(1-np.exp(-t*38)))) * np.exp(-t*24)
        hat = np.diff(rng.normal(0, .22, len(t)+1)) * np.exp(-t*75)
        x[round(start*sr):round(start*sr)+len(t)] += level * (kick+hat)
        add(start+.012, 36)
        add(start+.012, 42)
        add(start+.012, 43)
    for at in [.12, .31, 1.05, 6.4]:
        add(at, 51)
    before = deepcopy(rows)
    sf.write(tmp_path/'kit.wav', x, sr)
    resolved, report = resolve_hits(rows, tmp_path/'kit.wav')
    assert rows == before
    assert len(resolved) == 16 and {r['midi'] for r in resolved} == {36, 42}
    kick = [r for r in resolved if r['midi'] == 36]
    assert kick[0]['velocity'] > kick[1]['velocity'] + .1
    assert all(0 < row['velocity'] <= 1 for row in resolved)
    assert len(report['withheld']) == 12


@pytest.mark.parametrize('rate', [24000, 44100])
def test_crash_requires_a_ringing_tail_not_just_the_click_on_a_kick(tmp_path, rate):
    from server.drum_hits import resolve_hits
    rng = np.random.default_rng(17)
    x = np.zeros(rate * 4)
    hits = []
    for pitch, at, decay in [(49, .3, 44), (52, 1.15, 4), (57, 2.1, 35), (49, 3, 5)]:
        t = np.arange(round(.55 * rate)) / rate
        hit = .3 * np.sin(2*math.pi*t*61) * np.exp(-t*21)
        hit += .06 * np.diff(rng.normal(size=len(t)+1)) * np.exp(-t*decay)
        start = round(at*rate)
        x[start:start+len(t)] += hit
        for midi in (36, pitch):
            hits.append(dict(program=128, isDrum=True, midi=midi, start=at, end=at+.01))
    sf.write(tmp_path/'hits.wav', x, rate)
    before = deepcopy(hits)
    kept, receipt = resolve_hits(hits, tmp_path/'hits.wav')
    assert hits == before
    assert [e['start'] for e in kept if e['midi']==36] == [.3, 1.15, 2.1, 3]
    assert [e['midi'] for e in kept if e['midi']!=36] == [42, 52, 42, 49]
    assert [e['fromMidi'] for e in receipt['shortened']] == [49, 57]


def test_repeated_kick_body_is_independent_of_simultaneous_treble_instruments(tmp_path):
    from server.drum_hits import resolve_hits
    rate = 24000
    audio = np.zeros(9*rate)
    rng = np.random.default_rng(14)
    rows = []
    for i in range(18):
        at = .32 + .45*i
        t = np.arange(7200)/rate
        ring = .42 * np.sin(2*math.pi*60*t) * np.exp(-t*10)
        click = .24 * np.sin(2*math.pi*251*t) * np.exp(-t*89)
        sound = ring + click
        if i >= 15:
            sound += .1 * rng.normal(size=len(t)) * np.exp(-t*9)
        if i == 17:
            sound = .35*np.sin(2*math.pi*189*t) * np.exp(-t*10)
        start = round(at*rate)
        audio[start:start+len(t)] = sound
        midi = 36 if i < 15 else (51 if i==15 else 48)
        rows.append(dict(start=at, end=at+.01, midi=midi, isDrum=True, program=128))
    sf.write(tmp_path/'body.wav', audio, rate)
    kept, _ = resolve_hits(rows, tmp_path/'body.wav')
    assert [n['midi'] for n in kept if n['start']==rows[15]['start']] == [36, 51]
    assert [n['midi'] for n in kept if n['start']==rows[16]['start']] == [36]
    assert [n['midi'] for n in kept if n['start']==rows[17]['start']] == [48]
    # No self-training on a song with no other trustworthy kick examples.
    kept, _ = resolve_hits(rows[-3:], tmp_path/'body.wav')
    assert not any(n['midi']==36 for n in kept)


def test_brief_shell_clicks_do_not_become_full_backbeats(tmp_path):
    from server.drum_hits import resolve_hits
    rate = 24000
    audio = np.zeros(5*rate)
    t = np.arange(6000) / rate
    rng = np.random.default_rng(45)
    rows = []
    for i in range(10):
        at = .25+.45*i
        start = round(at*rate)
        audio[start:start+len(t)] = .16*rng.normal(size=len(t))*np.exp(-t*(135 if i%2 else 9))
        rows.append(dict(start=at, end=at+.01, midi=38, isDrum=True, program=128))
    sf.write(tmp_path/'snare.wav', audio, rate)
    hits, _ = resolve_hits(rows, tmp_path/'snare.wav')
    assert len(hits)==len(rows)
    assert max(h['velocity'] for h in hits[1::2]) < .6*min(h['velocity'] for h in hits[::2])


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


def test_written_section_never_sustains_a_pitch_over_its_next_attack():
    from server.score_rhythm import bowed_section_voices
    notes = [dict(start=start, midi=midi, duration=duration) for start, midi, duration in
             [(0, 60, 1.5), (0, 67, 4), (1, 60, 1), (2, 62, 1), (3, 67, 1)]]
    bowed_section_voices(notes, [{} for _ in notes])
    assert [n['duration'] for n in notes[:2]] == [1, 3]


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


@pytest.mark.parametrize('shift,bpm', [(0, 82), (2, 130), (-3, 97)])
def test_segment_harmony_uses_accents_and_preserves_empty_break(tmp_path, shift, bpm):
    from server.stem_harmony import analyze_accompaniment
    rate = 16000
    unit = 60/bpm
    x = np.zeros(round(rate*12*unit))
    bass = []
    for beat, tones, low, length in [(0, (60, 64, 67, 71), 36, 2),
                                     (2, (62, 65, 69), 38, 2),
                                     (4, (55, 59, 62, 65), 47, 4)]:
        for n in tones:
            tone(x, rate, beat*unit, length*unit, n+shift, gain=.09)
        bass.append(dict(start=beat, duration=length, midi=low+shift))
    sf.write(tmp_path/'stem-piano.wav', x, rate)
    # An unrelated, louder vocal cannot supply chords in the final rest.
    sf.write(tmp_path/'stem-vocals.wav', np.roll(x, round(rate*unit*4)), rate)
    chords, audit = analyze_accompaniment(tmp_path, [dict(role='bass', notes=bass)], 12, bpm, 0)
    assert [n['start'] for n in chords] == [0,2,4]
    assert [n['duration'] for n in chords] == [2,2,4]
    assert all({p % 12 for p in c['pitches']} == {(p+shift) % 12 for p in expected} for c, expected in
               zip(chords, [(60,64,67,71), (62,65,69), (55,59,62,65)]))
    assert 'maj7' in chords[0]['symbol'] and '7/' in chords[2]['symbol']
    assert audit['status'] == 'measured'


def test_bass_cannot_overlap_its_next_pickup_or_flatten_a_polyphonic_part():
    from server.multi import parts_from_multi_events
    events = [dict(start=t, end=b, midi=p, program=33, sourceId='bass', isDrum=False)
              for t,b,p in [(0, 1.37, 36), (1.375, 1.64, 41), (1.75, 1.95, 43)]]
    grid = dict(bpm=120, offsetSeconds=0.)
    part = parts_from_multi_events(events, grid, 2., readable=True)[0][0]
    assert {n['voice'] for n in part['notes']} == {'1'}
    assert part['notes'][0]['duration'] == part['notes'][1]['start'] == 2.75
    events[0]['end'] = 1.95
    part = parts_from_multi_events(events, grid, 2., readable=True)[0][0]
    assert part['notes'][0]['duration'] > part['notes'][1]['start']


@pytest.mark.parametrize('period', [.373, .49])
def test_repeated_drum_sounds_can_restore_missing_kick_but_not_a_break(tmp_path, period):
    from server.drum_hits import resolve_hits
    sr = 24000
    rng = np.random.default_rng(43)
    x = np.zeros(round(sr*period*33))
    hits = []
    t = np.arange(3900) / sr
    kick = .56 * np.sin(2*math.pi*(58*t + 2*(1-np.exp(-t*60)))) * np.exp(-t*21)
    snare = rng.normal(0., .21, len(t)) * np.exp(-t*33)
    for i in range(1,32):
        if i == 10:
            continue
        at = i * period
        x[round(at*sr):round(at*sr)+len(t)] = kick if i%2 == 0 else snare
        if i != 8:
            midi = 38 if i%2 else 43 if i == 6 else 36
            hits.append(dict(midi=midi, start=at, end=at+.01, isDrum=True, program=128))
    sf.write(tmp_path/'kit.wav', x, sr)
    actual, report = resolve_hits(hits, tmp_path/'kit.wav')
    assert [(round(e['start']/period), e['midi']) for e in actual] == [
        (i, 38 if i%2 else 36) for i in range(1,32) if i!=10]
    assert len(report['recovered']) == 2


def test_isolated_ticks_under_a_louder_sustain_require_a_real_rise(tmp_path):
    from server.drum_hits import resolve_hits

    rate = 24000
    rng = np.random.default_rng(32)
    times = np.cumsum(rng.uniform(.20, .41, 30))
    length = math.ceil(times[-1]) + 1
    track = .31 * np.sin(2*np.pi*77*np.arange(rate*length)/rate)
    t = np.arange(2400)/rate
    clicks = np.diff(rng.normal(0, .042, len(t)+1)) * np.exp(-t*80)
    labels, expected = [], []
    for i, at in enumerate(times):
        if i in (8, 23):  # audible spill, no attack
            continue
        track[round(at*rate):round(at*rate)+len(t)] += clicks
        expected.append(at)
        if i % 5:
            labels.append(dict(start=at, end=at+.01, program=128, isDrum=True, midi=42))
    sf.write(tmp_path/'hats.wav', track, rate)
    result, _ = resolve_hits(labels, tmp_path/'hats.wav')
    assert [e['midi'] for e in result] == [42]*len(expected)
    assert [e['start'] for e in result] == pytest.approx(expected, abs=.025)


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


def test_full_import_and_reengraving_use_same_measured_bass_and_chords(tmp_path):
    import json
    from server.audio_quality import _improve_multi_project
    from server.score_rebuild import rebuild

    sr = 16000
    low = np.zeros(6*sr)
    harmony = low.copy()
    events = []
    for k, (root, pitches) in enumerate([(31,[55,59,62]), (36,[60,64,67]), (29,[53,57,60])]):
        for at in [k*2, k*2+1]:
            tone(low,sr,at,.80,root)
        for pitch in pitches:
            tone(harmony,sr,k*2,1.8,pitch,.10)
            events.append(dict(start=k*2,end=k*2+1.8,midi=pitch,isDrum=False,program=0,sourceId='piano'))
    # A low proposal of the wrong pitch and no middle/ending bass.
    events.append(dict(start=0,end=.5,midi=38,isDrum=False,program=32,evidenceOrigins=['yourmt3_mix']))
    event_copy = deepcopy(events)
    sf.write(tmp_path/'stem-bass.wav',low,sr)
    sf.write(tmp_path/'stem-piano.wav',harmony,sr)
    model = dict(events=events,sourceRefinement=dict(version='multiscore-sources-1', decisions=[],
                 separatedSources={'bass':'stem-bass.wav','piano':'stem-piano.wav'}))
    raw = dict(id='raw',tempo=120,parts=[],key='C',timeSignature=[4,4],source=dict(kind='audio',warnings=[]),
               originalAudio={'offsetSeconds':0})
    grid = dict(bpm=120, offsetSeconds=0)
    request = dict(mode='multi',verification='full',tempo=120)
    result = _improve_multi_project(tmp_path,deepcopy(raw),model,grid,6,{},request)
    assert events == event_copy
    bass = next(p for p in result['parts'] if p['role']=='bass')
    assert [n['midi'] for n in bass['notes']] == [31,31,36,36,29,29]
    assert result['source']['analysis']['quality']['harmonyCoverage'] > .9
    bass['volume'] = .41
    for name, data in {'project':result,'request':request,'multi-events':dict(events=events),
                       'multi-source-events':model,'analysis-evidence':dict(analyzedDurationSeconds=6)}.items():
        (tmp_path/(name+'.json')).write_text(json.dumps(data))
    again, _ = rebuild(tmp_path)
    assert again['chords'] == result['chords']
    assert next(p for p in again['parts'] if p['role']=='bass')['volume'] == .41
    assert next(p for p in again['parts'] if p['role']=='bass')['notes'] == bass['notes']
    (tmp_path/'rhythm-section.json').unlink()
    with pytest.raises(FileNotFoundError):
        rebuild(tmp_path)


def test_new_draft_mix_only_sets_visible_faders_once_and_keeps_notated_dynamics():
    from server.rhythm_section import set_draft_levels, VERSION

    def track(role, program, voices=1):
        return dict(role=role, program=program, volume=.8, notes=[
            dict(start=i, duration=.75, midi=n+40, velocity=.5+i*.1)
            for i in range(4) for n in range(voices)])
    parts = [track('lead', 53), track('harmony', 53), track('percussion', 0),
             track('bass', 32), track('instrument', 48), track('instrument', 48, 4)]
    project = dict(parts=parts, source=dict(analysis=dict(quality={}, transforms=[])))
    raw = deepcopy(project)
    set_draft_levels(project)
    assert project == raw
    project['source']['analysis']['quality'].update(rhythmSectionVersion=VERSION)
    set_draft_levels(project)
    assert [p['notes'] for p in parts] == [p['notes'] for p in raw['parts']]
    lead, harmony, kit, bass, one, four = [p['volume'] for p in parts]
    assert 0 < kit < bass < lead <= 1 and 0 < harmony < lead
    assert 0 < four < one < lead
    parts[2]['volume'] = .42
    saved = deepcopy(project)
    set_draft_levels(project)
    assert project == saved


def test_short_separation_cannot_replace_an_entire_score(tmp_path):
    from server.rhythm_section import resolve_section

    events = [dict(isDrum=False, program=32, midi=34, start=0, end=1),
              dict(isDrum=True, program=128, midi=38, start=6.2, end=6.21)]
    for stem in ('bass', 'drums'):
        sf.write(tmp_path/f'stem-{stem}.wav', np.ones(24000), 24000)
    actual, receipt = resolve_section(deepcopy(events), tmp_path, dict(bpm=120), 8)
    assert actual == events
    assert receipt['bass']['status'] == receipt['drums']['status'] == 'unavailable'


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
