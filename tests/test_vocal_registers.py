"""Sung octave layers must be audible independently of a model's register choice."""
from copy import deepcopy
import json
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from server.vocal_registers import measure, reconcile, record

GRID = {'bpm': 120, 'offsetSeconds': -.5}
BACKING = [{'id': 'pad', 'midi': 57, 'start': 2., 'duration': 3., 'origin': 'transcribed',
            'sourceStartMs': 500, 'sourceEndMs': 2000}]


def fixture(tmp_path, *, front=69, issue='', lower=57, front_start=.5, pad_start=.72):
    rate = 16000
    t = np.arange(3 * rate) / rate
    frequency = 440 * 2 ** ((lower-69) / 12)
    # Unequal timbres, vibrato, pan and attacks. The pad enters later.
    def singer(f, start, release, vibrato, width):
        gate = np.clip(np.minimum(t-start, release-t)*20, 0., 1.)
        phase = np.cumsum(f * 2*np.pi/rate * (1 + .008*np.sin(2*np.pi*vibrato*t)))
        return gate * sum(np.sin(k*phase+.12*k) * gain for k, gain in enumerate(width, 1))

    fg = singer(frequency*(2 if front > lower else 1), front_start, 2, 5, [.18, .115, .08, .05, .014, .012])
    low = singer(frequency*(1 if front > lower else 2), pad_start, 1.85, 3.5, [.11, .035, .064, .01, .015])
    a = np.stack([fg, fg*.95], axis=1)
    b = np.stack([low, -.42*low], axis=1)
    if issue == 'bright unison':
        # Two independent vibratos, distinct positions, only ONE sung pitch.
        # The louder singer's second partial is stronger than her first.
        bright = singer(frequency, .5, 2, 4.3, [.042, .19, .037, .14, .018, .055])
        a = np.stack([bright, bright*.93], axis=1)
    if issue == 'mono':
        b[:, 1] = b[:, 0]
    if issue == 'single':
        b *= 0.
    if issue == 'delayed':
        b = np.stack([np.zeros_like(fg), np.roll(fg, round(rate/(2*frequency)))], axis=1)
    if issue == 'partial':
        b *= (t[:, None] < .89)
    if issue == 'different':
        b = np.stack([.13*np.sin(t*frequency*2*np.pi*1.14)]*2, axis=1)
        b[:, 1] *= -.75
    vox, mix = tmp_path/'vocals.wav', tmp_path/'mix.wav'
    sf.write(vox, a + b, rate)
    sf.write(mix, a if issue == 'no mix support' else a+b, rate)
    return vox, mix


def line(midi=57):
    melody = [{'id': 'm', 'midi': midi, 'start': 2., 'duration': 3., 'origin': 'transcribed'}]
    clock = [{'noteId': 'm', 'sourceStartSeconds': .50, 'sourceEndSeconds': 2.}]
    return melody, clock


@pytest.mark.parametrize('front,pad', [(69, 57), (57, 69), (73, 61)])
@pytest.mark.parametrize('issue', ['', 'single', 'bright unison', 'partial', 'no mix support', 'mono',
                                  'delayed', 'different', 'breath', 'no pitch', 'guitar'])
def test_sustain_edge_must_still_contain_two_spatially_separate_voices(tmp_path, front, pad, issue):
    """A bright unison has two tunings and a loud second partial, but no octave."""
    from server.backing_spectrum import BASE, TOP
    from server.vocal_blend import supports_edge

    vocals, mix = fixture(tmp_path, front=front, lower=min(front, pad), pad_start=.5, issue=issue)
    tracks = {k: np.ones((100, TOP-BASE+1)) for k in ('original', 'vocals', 'backing')}
    contour = np.full(100, np.nan)
    mixed = np.full(100, float(pad))
    if issue == 'breath':
        mixed[32:36] = np.nan
    if issue == 'no pitch':
        mixed[:] = np.nan
    if issue == 'guitar':
        tracks['instrument'] = tracks['backing']*8
    with sf.SoundFile(vocals) as voice, sf.SoundFile(mix) as original:
        confirmed = supports_edge((voice, original), np.arange(28, 44), front, pad, tracks, .5,
                                  contour, mixed, lambda: None)
    assert bool(confirmed) == (not issue)


@pytest.mark.parametrize('issue', ['', 'moved', 'stale contour', 'invalid', 'guide', 'linked', 'early', 'cancel'])
def test_only_the_current_octave_can_extend_to_the_recorded_release(tmp_path, issue):
    from server.backing_spectrum import BASE, TOP
    from server.branch_score_review import VERSION as PAIR
    from server.storage import Cancelled, atomic_json
    from server.vocal_grid import contour_digest
    from server.vocal_layers import analyze
    from server.vocal_registers import VERSION

    voice, mix = fixture(tmp_path, pad_start=.5)
    voice.rename(tmp_path/'stem-vocals.wav')
    mix.rename(tmp_path/'analysis.wav')
    notes, times = line(69)
    notes[0]['duration'] = 2.5
    times[0].update(scoreStartSeconds=.5, scoreEndSeconds=1.75, sourceEndSeconds=1.75,
                    sourceIds=['word'], fallback=False, onsetEvidence='decoder', releaseEvidence='decoder')
    if issue == 'moved':
        times[0]['scoreEndSeconds'] += .125
    if issue == 'early':
        times[0]['sourceEndSeconds'] = 1.15
    if issue == 'linked':
        notes[0]['tieTo'] = 'continuation'
    for name in ('game', 'branch-scores', 'backing', 'quality-models'):
        (tmp_path/name).mkdir()
    t = np.arange(300)/100
    track = dict(time=t, f0=np.full_like(t, 220), activation=np.ones_like(t))
    fingerprint = contour_digest(track)
    for folder in ('backing', 'branch-scores'):
        np.savez(tmp_path/folder/'vocals-fcpe.npz', **dict(track, f0=t*0))
    if issue == 'stale contour':
        track['f0'][:5] = 440
    if issue == 'invalid':
        track['time'][0] = np.nan
    np.savez(tmp_path/'quality-models/vocals-fcpe.npz', **track)
    pair = dict(version=PAIR, status='ready', bpm=120, offsetSeconds=-.5, timeSignature=[4, 4], steps=8,
                uploadSha256='source', lead=[dict(notes[0], sourceStartMs=500, sourceEndMs=1750)], backing=BACKING)
    atomic_json(tmp_path/'request.json', dict(uploadSha256='source'))
    atomic_json(tmp_path/'branch-scores/result.json', pair)
    atomic_json(tmp_path/'game/score-evidence.json', dict(details=dict(timing=times)))
    region = dict(start=.5, end=1.125, main=69, support=57, pairedFrames=10, supportFrames=15,
                  distinctFrames=6, guide=dict(id='pad', start=2., duration=1.25), anchors=['m'])
    update = dict(noteId='m', reason='sustain', startBeat=2., endBeat=4.5, midi=57)
    registers = dict(version=VERSION, pairs=[region], changes=[dict(noteId='m', before=57, after=69)])
    path = dict(stereoRegisters=registers, syllables=dict(changes=[update], mixedContourSha256=fingerprint))
    atomic_json(tmp_path/'quality-evidence.json', dict(foregroundPath=path))
    quality = dict(foregroundStatus='measured', stereoRegisterVersion=VERSION, syllableVersion='measured')
    guide = deepcopy(BACKING)
    if issue == 'guide':
        guide[0]['duration'] = 2.75
    project = dict(source=dict(analysis=dict(quality=quality, rhythm=GRID)), timeSignature=[4, 4], parts=[
        dict(id='lead', role='lead', notes=notes), dict(id='harmony-backing', role='harmony', notes=guide)])
    signals = {k: np.ones((75, TOP-BASE+1)) for k in ('original', 'vocals', 'lead', 'backing')}
    if issue == 'cancel':
        calls = 0

        def cancel():
            nonlocal calls
            calls += 1
            if calls > 2:  # both branches have already been decoded
                raise Cancelled()

        with pytest.raises(Cancelled):
            analyze(tmp_path, project, signals, cancel)
        return
    layer, = analyze(tmp_path, project, signals, lambda: None)['phrases']
    pad, = layer['notes']
    assert (pad['duration'], pad['sourceEndMs']) == ((1.25, 1125) if issue else (2.5, 1750))
    assert (pad['midi'], pad['pairedFrames'], layer['register']['main']) == (57, 10, 69)
    assert (notes[0]['duration'], BACKING[0]['duration']) == (2.5, 3.)


@pytest.mark.parametrize('front,printed', [(69, 57), (69, 69), (57, 57), (57, 69)])
def test_find_foreground_from_sound_not_register_or_model(tmp_path, front, printed):
    notes, clock = line(printed)
    original = deepcopy(notes)
    regions = measure(*fixture(tmp_path, front=front), notes, GRID)
    melody, audit = reconcile(notes, clock, GRID, regions, [{**BACKING[0], 'midi': 126-front}])
    assert notes == original
    assert melody == [{**original[0], 'midi': front}]
    pair, = audit['pairs']
    assert pair['main'] == front and pair['support'] == 126-front
    assert .62 < pair['start'] < .90 and 1.67 < pair['end'] < 1.96
    assert pair['anchors'] == ['m']


def test_live_quantizer_and_reopened_score_persist_same_register_evidence(tmp_path):
    """A shorter lead clips a longer guide at a computed beat, before JSON conversion."""
    from server.singing_score import infer_score_rhythm
    from server.storage import atomic_json, read_json
    from server.vocal_layers import _pads

    live = infer_score_rhythm([dict(id='lead', midi=57, start=.75, end=1.75)], GRID, [])
    regions = measure(*fixture(tmp_path), live[0], GRID)
    saved = []
    for notes, clock in [live, json.loads(json.dumps(live))]:
        melody, audit = reconcile(notes, clock, GRID, regions, BACKING)
        assert melody[0]['midi'] == 69
        report = {}
        record(report, audit)
        path = tmp_path / 'quality-evidence.json'
        atomic_json(path, {'foregroundPath': report})
        stored = read_json(path)['foregroundPath']['stereoRegisters']
        pair, = stored['pairs']
        assert pair['guide']['start'] + pair['guide']['duration'] <= 4.5
        layers = _pads(stored, melody, BACKING, {'backing': BACKING})
        assert [n['midi'] for p in layers for n in p['notes']] == [57]
        saved.append((stored, layers))
    assert saved[0] == saved[1]


@pytest.mark.parametrize('fail_write', [False, True])
def test_foreground_explanation_requires_a_persisted_decision(tmp_path, monkeypatch, fail_write):
    from server import branch_score_review, group_response, lead_phrase_review, vocal_focus
    from server.separator_stems import file_sha256
    from server.singing_score import infer_score_rhythm
    from server.storage import atomic_json, read_json

    notes, clock = infer_score_rhythm([dict(id='lead', midi=57, start=.75, end=1.75)], GRID, [])
    part = dict(id='game-vocals', role='lead', notes=notes)
    project = dict(parts=[part], measures=2, source=dict(warnings=[], analysis=dict(
        rhythm=GRID, backingHarmony={'status': 'complete'}, transforms=['initial'], quality={})))
    folder = tmp_path/'branch-scores'
    folder.mkdir()
    (tmp_path/'game').mkdir()
    path = folder/'vocals-fcpe.npz'
    np.savez(path, time=[], f0=[], activation=[])
    atomic_json(folder/'notation.json', dict(notes=notes, contourSha256=file_sha256(path), details=dict(timing=clock)))
    atomic_json(tmp_path/'quality-evidence.json', {})
    atomic_json(tmp_path/'game/score-evidence.json', dict(summary={}, details=dict(timing=clock)))
    vox, mix = fixture(tmp_path)
    vox.rename(tmp_path/'stem-vocals.wav')
    mix.rename(tmp_path/'analysis.wav')
    branch = {branch_score_review.FIELD: dict(status='ready', backing=BACKING)}
    monkeypatch.setattr(branch_score_review, 'recognize', lambda *a: {'source': {'analysis': branch}})
    monkeypatch.setattr(lead_phrase_review, '_envelope', lambda *a: (np.ones(300), .01))
    monkeypatch.setattr(lead_phrase_review, 'mixed_vocal_contour', lambda *a: None)
    monkeypatch.setattr(vocal_focus, 'samples', lambda *a: [])
    monkeypatch.setattr(vocal_focus, '_spectrum', lambda *a: [])
    monkeypatch.setattr(vocal_focus, 'choose_line', lambda *a: (notes, clock, dict(
        status='measured', foregroundUsed=1, phaseSeconds=0, withheld=[], replaced=[])))
    monkeypatch.setattr(vocal_focus, 'mark_narration', lambda *a, **k: (notes, []))
    monkeypatch.setattr(group_response, 'group_entries', lambda *a: [])
    if fail_write:
        def fail(*args):
            raise OSError('storage unavailable')
        monkeypatch.setattr(vocal_focus, 'atomic_json', fail)
    result = vocal_focus.resolve_foreground(tmp_path, project, {'mode': 'arrangement'},
                                            SimpleNamespace(check_cancelled=lambda: None))
    info = result['source']['analysis']
    assert info['quality']['foregroundStatus'] == ('unavailable' if fail_write else 'measured')
    assert result['parts'][0]['notes'][0]['midi'] == (57 if fail_write else 69)
    assert project['parts'][0]['notes'][0]['midi'] == 57
    if fail_write:
        assert info['transforms'] == ['initial']
        assert 'stereoRegisterVersion' not in info['quality']
    else:
        quality = read_json(tmp_path/'quality-evidence.json')['foregroundPath']
        receipt = read_json(tmp_path/'game/score-evidence.json')['details']['foregroundPath']
        assert quality['stereoRegisters'] == receipt['stereoRegisters']
        assert receipt['stereoRegisters']['changes'] == [dict(noteId='lead', before=57, after=69)]


@pytest.mark.parametrize('issue', ['single', 'mono', 'delayed', 'partial', 'different', 'no mix support'])
def test_one_singer_or_uncertain_octaves_leave_score_untouched(tmp_path, issue):
    notes, clock = line()
    regions = measure(*fixture(tmp_path, issue=issue, front=57), notes, GRID)
    assert not regions
    assert reconcile(notes, clock, GRID, regions, BACKING)[0] == notes


@pytest.mark.parametrize('pitch', [46, 53, 57, 62])
def test_bright_unison_has_two_vibratos_but_no_second_register(tmp_path, pitch):
    notes, clock = line(pitch)
    duet = fixture(tmp_path, front=pitch+12, lower=pitch, issue='bright unison')
    regions = measure(*duet, notes, GRID)
    after, info = reconcile(notes, clock, GRID, regions, [dict(BACKING[0], midi=pitch)])
    assert after == notes
    assert not info['pairs'] and not info['holds']


@pytest.mark.parametrize('change', [{'origin': 'manual'}, {'vocalDelivery': 'spoken'}, {'lyric': 'words'},
                                   {'tieTo': 'next'}, {'ornament': 'mordent'}])
def test_never_replace_authored_or_unpitched_material(tmp_path, change):
    notes, clock = line()
    regions = measure(*fixture(tmp_path), notes, GRID)
    assert regions
    notes[0].update(change)
    result, report = reconcile(notes, clock, GRID, regions, BACKING)
    assert result == notes and not report['pairs']


def test_location_never_inferred_from_a_similar_earlier_phrase(tmp_path):
    notes, clock = line()
    notes.extend([{**notes[0], 'id': 'later', 'start': 6}])
    clock.extend([{'noteId': 'later', 'sourceStartSeconds': 2.5, 'sourceEndSeconds': 4}])
    regions = measure(*fixture(tmp_path), notes, GRID)
    result, report = reconcile(notes, clock, GRID, regions, BACKING)
    assert [n['midi'] for n in result] == [69, 57]
    assert len(report['pairs']) == 1


@pytest.mark.parametrize('change', [{'midi': 69}, {'duration': .25}, {'start': 4.75}, {'sourceEndMs': 800},
                                    {'origin': 'manual'}, {'vocalDelivery': 'spoken'}])
def test_unsupported_register_is_not_written(tmp_path, change):
    notes, clock = line()
    regions = measure(*fixture(tmp_path), notes, GRID)
    assert regions
    result, audit = reconcile(notes, clock, GRID, regions, [{**BACKING[0], **change}])
    assert result == notes and audit['pairs'] == []


@pytest.mark.parametrize('front', [57, 69])
def test_split_guide_compares_the_same_sounding_interval(tmp_path, front):
    notes, clock = line(126-front)
    regions = measure(*fixture(tmp_path, front=front), notes, GRID)
    whole = {**BACKING[0], 'midi': 126-front}
    split = [dict(whole, id='a', duration=1.5, sourceEndMs=1250),
             dict(whole, id='b', start=3.5, duration=1.5, sourceStartMs=1250)]
    melody, audit = reconcile(notes, clock, GRID, regions, split)
    assert melody == reconcile(notes, clock, GRID, regions, [whole])[0]
    assert melody[0]['midi'] == front
    assert [p['guide']['id'] for p in audit['pairs']] == ['a', 'b']
    assert len(audit['changes']) == 1
    for pair, n in zip(audit['pairs'], split):
        guide = pair['guide']
        assert n['start'] <= guide['start'] < guide['start'] + guide['duration'] <= n['start'] + n['duration']
        assert 3 <= pair['distinctFrames'] <= pair['pairedFrames'] <= pair['supportFrames']
    # Counting the same evidence twice must never meet the coverage requirement.
    assert reconcile(notes, clock, GRID, regions, [split[0], dict(split[0], id='copy')])[0] == notes


def test_a_centred_sustain_can_continue_after_the_partner_releases(tmp_path):
    notes, clock = line()
    paths = fixture(tmp_path)
    for path in paths:
        stereo, rate = sf.read(path)
        # Recover the centre from the known test panning after the pad leaves.
        i = round(1.38*rate)
        fg = (stereo[i:, 1]+.42*stereo[i:, 0]) / 1.37
        stereo[i:] = np.stack([fg, fg*.95], axis=1)
        sf.write(path, stereo, rate)
    regions = measure(*paths, notes, GRID)
    melody, audit = reconcile(notes, clock, GRID, regions, BACKING)
    assert melody[0]['midi'] == 69
    pair, = audit['pairs']
    assert pair['end'] < 1.49 and pair['guide']['start'] + pair['guide']['duration'] <= 4.0
    # A short pair followed by silence is not a sustained lead.
    for path in paths:
        stereo, rate = sf.read(path)
        stereo[round(1.38*rate):] = 0
        sf.write(path, stereo, rate)
    assert reconcile(notes, clock, GRID, measure(*paths, notes, GRID), BACKING)[0] == notes


@pytest.mark.parametrize('tail', [False, True])
@pytest.mark.parametrize('solo_duration', [.75, .45])
def test_a_lower_singer_brightening_the_vowel_cannot_extend_the_upper_voice(tmp_path, tail, solo_duration):
    """The second harmonic gets louder, while its pitch and position
    belong entirely to the remaining singer. Only the overlap is a duet."""
    notes, clock = line()
    paths = fixture(tmp_path)
    for path in paths:
        audio, rate = sf.read(path)
        t = np.arange(len(audio)) / rate
        phase = np.cumsum(2*np.pi * 220/rate * (1+.006*np.sin(2*np.pi*5*t)))
        bright = sum(np.sin(k*phase)*gain for k, gain in enumerate((.08,.16,.06,.067,.02), 1))
        one = (t >= 2-solo_duration) if tail else (t < .5+solo_duration)
        audio[one] = np.stack([bright, bright*.96], axis=1)[one]
        sf.write(path, audio, rate)
    regions = measure(*paths, notes, GRID)
    assert regions and regions[0]['main'] == 69
    assert reconcile(notes, clock, GRID, regions, BACKING)[0] == notes


def test_even_a_long_duet_cannot_override_the_other_singers_silent_release(tmp_path):
    notes, clock = line()
    paths = fixture(tmp_path)
    for path in paths:
        audio, rate = sf.read(path)
        audio[round(1.5*rate):] = 0
        sf.write(path, audio, rate)
    regions = measure(*paths, notes, GRID)
    assert regions[0]['end'] - regions[0]['start'] > .8
    assert reconcile(notes, clock, GRID, regions, BACKING)[0] == notes


@pytest.mark.parametrize('interruption,expected', [('narrow', 1), ('silence', 2), ('reversal', 2)])
def test_width_flicker_is_not_a_breath(interruption, expected):
    from server.vocal_registers import _regions
    # The identical pair stays audible; it briefly loses width during a vowel.
    data = np.ones((48, 1, 6), dtype=bool)
    if interruption == 'silence':
        data[18:30] = False
    elif interruption == 'reversal':
        data[18:30, :, 4] = False
    else:
        data[18:30, :, 2] = False
    spans = _regions(data)
    assert len(spans) == expected
    assert sum(r['pairedFrames'] for r in spans) == 36
    assert all(r['main'] == 52 for r in spans)


@pytest.mark.parametrize('barrier', ['', 'breath', 'reverse', 'new-word', 'missing', 'unconfirmed', 'long'])
def test_two_separately_confirmed_sides_of_the_same_vowel(barrier):
    from server.vocal_registers import _regions
    # The quiet harmonics disappear briefly along with the stereo width.
    # Both fundamentals remain in the mix. A vowel formant alone is insufficient.
    data = np.zeros((86, 18, 6), bool)
    sound = data[:, 17]
    sound[8:72] = True
    sound[32:42, 1:4] = False
    if barrier == 'breath':
        sound[37, 0] = False
    if barrier == 'reverse':
        sound[34:40, 2] = True
        sound[34:40, 4] = False
    if barrier == 'missing':
        sound[32:42, 5] = False
    if barrier == 'unconfirmed':
        sound[42:, 3] = False
    if barrier == 'long':
        sound[42:52, 1:4] = False
    lead = dict(id='sung', midi=69, start=0, duration=6.5, origin='transcribed')
    lines = [lead] if barrier != 'new-word' else [
        {**lead, 'duration': 3}, {**lead, 'id': 'new', 'start': 3, 'duration': 3.5}]
    backing = [{**lead, 'midi': 57, 'id': 'answer', 'sourceStartMs': 0, 'sourceEndMs': 3250}]
    clock = [dict(noteId=m['id'], sourceStartSeconds=m['start']/2,
                  sourceEndSeconds=(m['start']+m['duration'])/2) for m in lines]
    before = deepcopy(lines)
    out, report = reconcile(lines, clock, dict(offsetSeconds=0, bpm=120), _regions(data), backing)
    assert out == lines == before
    pair, = report['pairs']
    if barrier:
        assert pair['end'] <= 1.5 and pair['pairedFrames'] <= 24
    else:
        assert pair['end'] > 2.8 and pair['guide']['duration'] > 4
        assert pair['pairedFrames'] == pair['distinctFrames'] == 54
        assert pair['supportFrames'] == 64


def test_a_lower_fifth_can_put_its_third_partial_in_the_octave_bin(tmp_path):
    """The lead and this harmony both have a partial near 2f. Nobody sings 2f."""
    rate = 16000
    t = np.arange(rate*3)/rate
    def voice(frequency, amplitudes, speed):
        phase = np.cumsum(2*np.pi*frequency/rate * (1 + .012*np.sin(2*np.pi*speed*t)))
        return sum(a*np.sin((k+1)*phase) for k, a in enumerate(amplitudes))

    lead = voice(220, [.15, .064, .07, .023, .02, .01], 5.3)
    lower = voice(220*2/3, [.14, .058, .065, .03, .02, .01], 4.2)
    stereo = np.stack([lead+lower, .96*lead-.72*lower], axis=1)
    for f in ('vox.wav', 'mix.wav'):
        sf.write(tmp_path/f, stereo, rate)
    notes, clock = line(57)
    regions = measure(tmp_path/'vox.wav', tmp_path/'mix.wav', notes, GRID)
    assert not reconcile(notes, clock, GRID, regions, [dict(BACKING[0], midi=69)])[1]['pairs']


@pytest.mark.parametrize('split', ['detuning', 'moving', 'solo', 'short-pad'])
@pytest.mark.parametrize('high', [False, True])
def test_follow_the_singer_across_note_boundaries_without_extending_the_pad(split, high):
    from server.vocal_registers import _regions
    # 3 s at 25 Hz. Each half of the centre line was decoded separately.
    # The other singer has a different syllable count and release.
    data = np.ones((75, 1, 6), dtype=bool)
    data[:, 0, 4] = high
    if split == 'detuning':
        data[:37, 0, 3] = False
    elif split == 'moving':
        data[22:48, 0, 2] = False
        data[np.arange(23, 48, 5), 0, 1] = False
    elif split == 'solo':
        data[36:, 0, :4] = False
    else:
        data[:31, 0, :4] = False
        data[47:, 0, :4] = False
    main, support = (52, 40) if high else (40, 52)
    melody = [dict(id=f'm{i}', midi=support, start=3*i, duration=3, origin='transcribed') for i in range(2)]
    clock = [dict(noteId=f'm{i}', sourceStartSeconds=1.5*i, sourceEndSeconds=1.5*(i+1)) for i in range(2)]
    guides = [dict(id=f'p{i}', midi=support, start=3*i, duration=3,
                   sourceStartMs=i*1500, sourceEndMs=(i+1)*1500) for i in range(2)]
    fixed, evidence = reconcile(melody, clock, dict(GRID, offsetSeconds=0), _regions(data), guides)
    assert fixed == [dict(n, midi=main) for n in melody]
    assert all(pair['distinctFrames'] >= 3 for pair in evidence['pairs'])
    assert len(evidence['changes']) == 2
    if split in ('detuning', 'solo'):
        assert len(evidence['pairs']) == 1
        assert evidence['pairs'][0]['guide']['id'] == ('p1' if split == 'detuning' else 'p0')


@pytest.mark.parametrize('late', [True, False])
@pytest.mark.parametrize('upper', [True, False])
def test_later_octave_pair_does_not_own_previous_attack(late, upper):
    from server.vocal_registers import _regions
    data = np.ones((50, 1, 6), dtype=bool)
    data[:, 0, 4] = upper
    data[:12, 0, :4] = False
    if late:
        # Most of the preceding note still has centre support, but only
        # after its attack. There is no evidence of a duet until note two.
        data[:3, 0, 5] = False
    main, pad = (52, 40) if upper else (40, 52)
    notes = [dict(id=str(i), midi=pad, start=i, duration=d, origin='transcribed')
             for i, d in enumerate((1, 3))]
    timing = [dict(noteId=n['id'], sourceStartSeconds=n['start']/2,
                   sourceEndSeconds=(n['start']+n['duration'])/2) for n in notes]
    guide = [dict(BACKING[0], start=1, midi=pad)]
    result, audit = reconcile(notes, timing, dict(GRID, offsetSeconds=0), _regions(data), guide)
    assert [n['midi'] for n in result] == [pad if late else main, main]
    assert audit['pairs'][0]['anchors'] == ['1']
    assert [n['midi'] for n in notes] == [pad, pad]


@pytest.mark.parametrize('barrier', ['gap', 'manual', 'spoken', 'other', 'opposite', 'no centre'])
def test_a_local_register_decision_does_not_rewrite_the_next_phrase(barrier):
    from server.vocal_registers import _regions
    data = np.ones((76, 1, 6), dtype=bool)
    data[25:, 0, :4] = False
    notes = [dict(id=f'm{i}', start=2*i, duration=2, midi=40, origin='transcribed') for i in range(3)]
    if barrier == 'manual':
        notes[1]['origin'] = 'manual'
    elif barrier == 'spoken':
        notes[1]['vocalDelivery'] = 'spoken'
    elif barrier == 'other':
        notes[1]['midi'] = 42
    elif barrier == 'gap':
        notes[1]['start'] += .75
        notes[1]['duration'] -= .75
    elif barrier == 'opposite':
        data[25:, 0, 4] = False
    else:
        data[25:, 0, 5] = False
    times = [dict(noteId=n['id'], sourceStartSeconds=n['start']/2,
                  sourceEndSeconds=(n['start']+n['duration'])/2) for n in notes]
    guide = [dict(id='pad', start=0, duration=2, midi=40, sourceStartMs=0, sourceEndMs=1000)]
    result, audit = reconcile(notes, times, dict(GRID, offsetSeconds=0), _regions(data), guide)
    assert result[0]['midi'] == 52 and result[1:] == notes[1:]
    assert len(audit['pairs']) == 1


def test_an_isolated_pitch_may_trace_but_never_create_or_reverse_a_pair():
    from server.vocal_registers import _regions

    # The mix changes halfway through. The second half has clear stereo
    # separation. The first has two distinct tunings but a masked centre.
    data = np.ones((75, 1, 6), dtype=bool)
    data[:45, 0, 2] = False
    data[:45, 0, 4:] = False
    contour = np.full(75, 52.)
    assert min(_regions(data)[0]['centre']) == 45
    matched, = _regions(data, contour)
    assert min(matched['centre']) == 0
    assert matched['pairedFrames'] == matched['distinctFrames'] == 30
    assert min(_regions(data, np.full(75, 40.))[0]['centre']) == 45
    for missing in (0, 1, 3):
        drop = data.copy()
        drop[:45, 0, missing] = False
        assert min(_regions(drop, contour)[0]['centre']) == 45
    reverse = data.copy()
    reverse[:45, 0, 2] = True
    assert min(next(r for r in _regions(reverse, contour) if r['main'] == 52)['centre']) == 45
    data[:, 0, 2] = False
    assert _regions(data, contour) == []


def test_contour_observations_are_local_and_never_interpolated():
    from server.backing_spectrum import pitch_at
    c = dict(time=np.array([.08, .12, .16, .27]), f0=np.array([220., 440., 330., 220.]),
             activation=np.array([1., .3, 1., 1.]))
    samples = pitch_at(c, np.arange(2, 8)/25)
    assert samples[[0, 5]].tolist() == [57, 57]
    assert np.isnan(samples[[1, 3, 4]]).all()
    assert samples[2] == pytest.approx(64, abs=.03)


def delayed_entry(tmp_path, front=69, *, sounding=.5, issue='', lower=57):
    pad = 2*lower+12-front
    melody = [dict(id='word', start=1., duration=1., origin='transcribed', midi=pad),
              dict(id='late', start=3., duration=2., origin='transcribed', midi=front)]
    def event(key, a, b):
        return dict(noteId=key, sourceIds=[key], sourceStartSeconds=a, sourceEndSeconds=b,
                    scoreStartSeconds=a, scoreEndSeconds=b, fallback=False)
    clock = [event('word', 0., .5), event('late', 1., 2.)]
    mixed = ([dict(id='heard', start=2., duration=2.5, origin='transcribed', midi=pad)],
             [event('heard', .5, 1.75)])
    guide = [{**BACKING[0], 'midi': pad, 'sourceEndMs': 1850}]
    audio = fixture(tmp_path, front=front, lower=lower, front_start=sounding, pad_start=.5, issue=issue)
    regions = measure(*audio, melody+guide, GRID)
    return melody, clock, GRID.copy(), regions, guide, mixed, {'replaced': ['heard']}


@pytest.mark.parametrize('front,lower', [(69, 57), (57, 57), (63, 51), (54, 54)])
def test_restore_earlier_centre_when_the_separator_kept_only_its_tail(tmp_path, front, lower):
    from server.vocal_registers import align_entrances
    args = delayed_entry(tmp_path, front, lower=lower)
    before = deepcopy(args)
    melody, timing, trace = align_entrances(*args)
    assert args == before
    assert melody == [args[0][0], {**args[0][1], 'start': 2., 'duration': 3.}]
    assert timing[1] == {**args[1][1], 'sourceStartSeconds': .5, 'scoreStartSeconds': .5,
                         'sourceIds': ['heard', 'late']}
    assert trace['entrances'][0]['noteId'] == 'late'
    assert trace['entrances'][0]['beforeSourceSeconds'] == 1.
    duet, = trace['pairs']
    assert duet['main'] == front and duet['support'] == args[4][0]['midi']
    assert duet['start'] >= args[3][0]['start'] and duet['start'] < 1.
    assert duet['guide']['start']+duet['guide']['duration'] <= 5.
    json.dumps(trace, allow_nan=False)


@pytest.mark.parametrize('barrier', ['later singer', 'later after pad', 'mono', 'partial', 'mixed off grid',
                                    'heard earlier', 'protected', 'withheld', 'word', 'ornament', 'score overlap',
                                    'source overlap', 'spoken', 'manual pad', 'pad off grid', 'different centre',
                                    'missing beginning', 'breath', 'no simultaneous voices', 'no independent tuning',
                                    'fallback', 'no common vowel', 'duplicate', 'no guide'])
def test_never_pull_a_real_late_singer_forward(tmp_path, barrier):
    from server.vocal_registers import align_entrances
    args = delayed_entry(tmp_path, sounding={'later singer': 1., 'later after pad': .78}.get(barrier, .5),
                         issue=barrier)
    notes, timing, grid, regions, backing, (mixed, actual), report = args
    if barrier == 'mixed off grid':
        mixed[0]['start'] -= .25
    if barrier == 'heard earlier':
        actual[0]['sourceStartSeconds'] -= .14
    if barrier == 'protected':
        report['phraseRecovery'] = {'events': [{'noteId': 'late'}]}
    if barrier == 'withheld':
        report['replaced'] = []
    if barrier == 'word':
        notes[1]['lyric'] = 'hah'
    if barrier == 'ornament':
        notes[0]['slurTo'] = 'late'
    if barrier == 'score overlap':
        notes[0]['duration'] += .25
    if barrier == 'source overlap':
        timing[0]['sourceEndSeconds'] += .12
    if barrier == 'spoken':
        mixed[0]['vocalDelivery'] = 'spoken'
    if barrier == 'manual pad':
        backing[0]['origin'] = 'manual'
    if barrier == 'pad off grid':
        backing[0]['start'] += .25
    if barrier == 'different centre':
        mixed[0]['midi'] -= 2
    if barrier == 'missing beginning':
        regions[0]['centre'] = [j for j in regions[0]['centre'] if j >= 14]
    if barrier == 'breath':
        regions[0]['centre'] = [j for j in regions[0]['centre'] if not 15 <= j < 20]
    if barrier == 'no simultaneous voices':
        regions[0]['frames']['pairedFrames'] = [j for j in regions[0]['frames']['pairedFrames'] if j >= 23]
    if barrier == 'no independent tuning':
        regions[0]['frames']['distinctFrames'] = [j for j in regions[0]['frames']['distinctFrames'] if j >= 23]
    if barrier == 'fallback':
        actual[0]['fallback'] = True
    if barrier == 'no common vowel':
        actual[0]['sourceEndSeconds'] = 1.01
    if barrier == 'duplicate':
        mixed.append({**mixed[0], 'id': 'another'})
        actual.append({**actual[0], 'noteId': 'another'})
        report['replaced'].append('another')
    if barrier == 'no guide':
        backing.clear()
    melody, clock, trace = align_entrances(*args)
    assert melody == notes and clock == timing
    assert not trace.get('entrances')
