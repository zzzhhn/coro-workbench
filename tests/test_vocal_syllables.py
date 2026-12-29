"""End-to-end acoustic examples, transposed and re-timed without a song fixture."""
from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf

from server import vocal_grid, vocal_syllables
from server.separator_stems import file_sha256
from server.storage import Cancelled, atomic_json


def take(root, bpm=120, pitch=55, offset=-.25, *, second=True, slur=False):
    grid = dict(bpm=bpm, offsetSeconds=offset, timeSignature=[4, 4], beatInlierFraction=.95,
                beatResidualMedianSeconds=.01, downbeatCoherence=.9)
    step = 60/bpm/4
    duration = round(134*step+offset, 2)
    rate = vocal_grid.RATE
    t = np.arange(round(duration*rate))/rate
    audio = np.zeros_like(t)
    times = np.arange(0, duration, .01)
    f0 = np.zeros_like(times)
    notes, clock, events = [], [], []
    for index in range(64):
        start = 1+index*.5
        base = offset+start*step*4
        midi = pitch+(0, 3, 7, 5, 4, 9, 7, 2)[index % 8]
        frequency = 440*2**((midi-69)/12)
        key = f'game-{len(events)}'
        n = dict(id=key, midi=midi, start=start, duration=.5, velocity=.7, origin='transcribed')
        notes.append(n)
        clock.append(dict(noteId=key, sourceIds=[key], sourceStartSeconds=base, sourceEndSeconds=base+step*2,
                          scoreStartSeconds=base, scoreEndSeconds=base+step*2, wordId=None, fallback=False))
        pulses = 2 if index == 30 and second else 1
        for k in range(pulses):
            a, b = base+k*step, base+(k+1)*2*step/pulses
            events.append(dict(start=a, end=b, midi=midi, midiFloat=float(midi)))
            mask = (t >= a) & (t < b)
            local = t[mask]-a
            envelope = np.minimum(np.clip(local/.008, 0, 1), np.clip((b-a-local)/.04, 0, 1))
            wave = 2*np.pi*local*frequency
            audio[mask] = envelope*(.35*np.sin(wave)+.25*np.sin((5 if k else 2)*wave))
            f0[(times >= a) & (times < b-.015)] = frequency
    if slur:
        notes[29]['slurTo'] = notes[31]['id']
    else:
        notes[2]['slurTo'] = notes[4]['id']
    track = dict(time=times, f0=f0, activation=(f0 > 0).astype(float))
    hashes = {}
    for name, role in [('game', 'vocals'), ('branch-scores', 'lead'), ('backing', 'backing')]:
        path = root/f'stem-{role}.wav'
        sf.write(path, audio, rate)
        hashes[role] = file_sha256(path)
        folder = root/name
        folder.mkdir()
        np.savez(folder/'vocals-fcpe.npz', **track)
        atomic_json(folder/'score-evidence.json', dict(contourSha256=file_sha256(folder/'vocals-fcpe.npz')))
        atomic_json(folder/'raw.json', dict(sourceSha256=hashes[role], modelHashes={}, referenceUsed=False,
                                            startSeconds=0, seconds=duration, events=events))
    return dict(directory=root, notes=notes, clock=clock, grid=grid, meter=[4, 4], mixed=track, lead=track,
                report=dict(phaseSeconds=0, manualNoteEdits=0, referenceNotesUsed=False),
                pair=dict(stemSha256=hashes, lead=[]), check=lambda: None)


@pytest.mark.parametrize('together', [True, False])
def test_one_decoder_register_flicker_only_changes_an_independent_untexted_line(tmp_path, together):
    args = take(tmp_path, bpm=96, second=False)
    if not together:
        harmony = dict(args['lead'], f0=np.full_like(args['lead']['time'], 130.81))
        path = tmp_path / 'backing' / 'vocals-fcpe.npz'
        np.savez(path, **harmony)
        atomic_json(path.with_name('score-evidence.json'), dict(contourSha256=file_sha256(path)))
    n, r = args['notes'][30], args['clock'][30]
    n['duration'] = 1
    r['sourceEndSeconds'] = r['scoreEndSeconds'] = args['clock'][31]['sourceEndSeconds']
    args['notes'][30:32] = [dict(n, duration=.125, midi=n['midi']-12),
                            dict(n, start=n['start']+.125, duration=.875, id='tail')]
    cut = r['sourceStartSeconds'] + .125*60/96
    args['clock'][30:32] = [dict(r, scoreEndSeconds=cut, sourceEndSeconds=cut),
                            dict(r, noteId='tail', sourceIds=['tail'], scoreStartSeconds=cut, sourceStartSeconds=cut)]
    before = deepcopy((args['notes'], args['clock']))
    out, clock, _, update = vocal_syllables.refine(**args, isolated=([], []))
    assert (args['notes'], args['clock']) == before
    assert update['syllables']['path'] == ('joint' if together else 'foreground')
    if together:
        assert 'sungPhrasing' not in update
    else:
        assert out[30] == n and clock[30] == dict(r, sourceIds=[n['id'], 'tail'])
        assert len(out) == len(clock) == update['scoreNotes'] == 63
        assert update['sungPhrasing']['moves'][0]['kind'] == 'register'


@pytest.mark.parametrize('bpm,pitch,offset', [(120, 55, -.25), (98, 63, .13)])
def test_second_consonant_in_one_gate_has_its_own_clock(tmp_path, bpm, pitch, offset):
    args = take(tmp_path, bpm, pitch, offset)
    before = deepcopy((args['notes'], args['clock']))
    notes, timing, opening, report = vocal_syllables.refine(**args)
    assert (args['notes'], args['clock']) == before and not opening
    assert notes[:5] == before[0][:5] and timing[:5] == before[1][:5]
    assert len(notes) == len(timing) == 65
    assert [n['start'] for n in notes[30:32]] == [16, 16.25]
    assert [n['midi'] for n in notes[30:32]] == [pitch+7]*2
    assert timing[31]['sourceStartSeconds'] == pytest.approx(offset+16.25*60/bpm)
    assert report['syllables']['added'] == 1
    assert len(set(n['id'] for n in notes)) == len(notes)
    assert [r['noteId'] for r in timing] == [n['id'] for n in notes]
    for r, following in zip(timing, timing[1:]):
        assert r['sourceStartSeconds'] < r['sourceEndSeconds'] <= following['sourceStartSeconds']+1e-6


@pytest.mark.parametrize('second,slur', [(False, False), (True, True)])
def test_no_extra_attack_in_a_continuous_vowel_or_under_a_slur(tmp_path, second, slur):
    args = take(tmp_path, second=second, slur=slur)
    notes, timing, opening, report = vocal_syllables.refine(**args)
    assert not opening and not report['syllables']['changes']
    assert (notes, timing) == (args['notes'], args['clock'])


@pytest.mark.parametrize('linked', [False, True])
def test_sung_tail_can_fill_a_written_gap_without_moving_the_listening_anchor(tmp_path, linked):
    args = take(tmp_path, second=False, slur=linked)
    before = args['notes'][30]
    old = args['clock'][30]
    before['duration'] = .25
    old['scoreEndSeconds'] -= .125
    old['sourceEndSeconds'] -= .085
    result = vocal_syllables.refine(**args)
    if linked:
        assert result[:2] == (args['notes'], args['clock'])
        assert not result[-1]['syllables']['changes']
        return
    notes, timing, _, changes = result
    assert [n['id'] for n in notes] == [n['id'] for n in args['notes']]
    assert notes[30]['duration'] == .5 and before['duration'] == .25
    assert timing[30]['scoreEndSeconds'] == old['scoreEndSeconds']+.125
    assert timing[30]['sourceEndSeconds'] == old['sourceEndSeconds']
    assert changes['syllables']['changes'][0]['reason'] == 'vowel-release'


@pytest.mark.parametrize('bpm,key', [(96, 52), (127, 64)])
@pytest.mark.parametrize('mode', ['other line', 'clean', 'weak lead', 'weak mix'])
def test_steady_lead_can_be_heard_without_a_unison_backing_track(tmp_path, bpm, key, mode):
    args = take(tmp_path, bpm, key, second=mode != 'clean')
    # A different singer holds a note unrelated to the changing melody.
    folder = tmp_path / 'backing'
    path = folder / 'vocals-fcpe.npz'
    harmony = dict(args['lead'], f0=np.full_like(args['lead']['time'], 440*2**((key-5-69)/12)))
    np.savez(path, **harmony)
    atomic_json(folder/'score-evidence.json', dict(contourSha256=file_sha256(path)))
    if mode.startswith('weak'):
        args['lead' if mode == 'weak lead' else 'mixed'] = harmony
        assert vocal_syllables.refine(**args) is None
        return
    notes, clock, opening, updates = vocal_syllables.refine(**args)
    record = updates['syllables']
    assert record['path'] == 'foreground' and not opening
    assert not record['displaced'] and len(notes) == len(clock)
    assert record['added'] == int(mode == 'other line')
    if mode == 'clean':
        assert notes == args['notes'] and clock == args['clock'] and not record['changes']
    else:
        assert [n['midi'] for n in notes[30:32]] == [key+7]*2
        assert clock[31]['sourceStartSeconds'] == pytest.approx(-.25+16.25*60/bpm)


@pytest.mark.parametrize('variation', ['clear', 'partner', 'slur', 'quiet', 'spoken'])
def test_noise_before_a_fresh_attack_needs_an_actual_vowel_release(variation):
    from server.vocal_articulation import _releases
    from server.vocal_sequence import Line
    from types import SimpleNamespace

    notes = [dict(id=str(i), midi=62, start=i/4, duration=1 if i == 8 else .5) for i in (2, 4, 6, 8, 12, 14)]
    f = SimpleNamespace(t=np.arange(18)*.13, voiced=np.full((3, 18, 12), 62.), activity=np.full((3, 18), 10.))
    f.voiced[:, 10:12] = 0
    if variation == 'partner':
        f.voiced[1, 10:12] = 62.
    if variation == 'slur':
        notes[2]['slurTo'] = '12'
    if variation == 'quiet':
        f.activity[:, 12] = 1.
    if variation == 'spoken':
        notes[3]['vocalDelivery'] = 'spoken'
    line = Line(notes)
    _releases(f, line)
    assert line.slots[8].end == (10 if variation == 'clear' else 12)


@pytest.mark.parametrize('issue', ['lyrics', 'previous', 'unsteady', 'meter', 'source', 'manual', 'clock', 'grace',
                                   'scoreStartSeconds', 'scoreEndSeconds'])
def test_do_not_plan_a_new_line_over_existing_or_unsuitable_material(tmp_path, issue):
    a = take(tmp_path)
    if issue == 'lyrics':
        a['notes'][6]['lyric'] = 'stay'
    elif issue == 'previous':
        a['notes'][8]['id'] = a['clock'][8]['noteId'] = 'vowel-20'
    elif issue == 'unsteady':
        a['grid']['beatInlierFraction'] = .42
    elif issue == 'meter':
        a['meter'] = a['grid']['timeSignature'] = [6, 8]
    elif issue == 'source':
        a['report']['referenceNotesUsed'] = True
    elif issue == 'manual':
        a['report']['manualNoteEdits'] = 2
    elif issue == 'clock':
        a['clock'][2]['sourceIds'] = []
    elif issue in ('scoreStartSeconds', 'scoreEndSeconds'):
        a['clock'][3][issue] += .03
    else:
        a['notes'][6]['graceBefore'] = [60]
    a['check'] = lambda: pytest.fail('Must not load any recording')
    assert vocal_syllables.refine(**a) is None


@pytest.mark.parametrize('damage', ['audio', 'contour', 'reference', 'gap', 'nan', 'reordered', 'connection'])
def test_stale_or_partial_evidence_never_changes_the_prior_line(tmp_path, damage):
    from server.storage import read_json
    args = take(tmp_path)
    if damage == 'audio':
        args['pair']['stemSha256']['lead'] = '0'*64
    elif damage == 'gap':
        args['mixed']['time'][20:] += .01
    elif damage == 'contour':
        atomic_json(tmp_path/'backing/score-evidence.json', {})
    elif damage == 'connection':
        args['notes'][3]['tieTo'] = 'missing'
    else:
        path = tmp_path/'game/raw.json'
        raw = read_json(path)
        if damage == 'reference':
            raw['referenceUsed'] = True
        elif damage == 'reordered':
            raw['events'][1:3] = raw['events'][1:3][::-1]
        else:
            raw['events'][1]['midiFloat'] = float('nan')
        # Deliberately bypass the production writer, which rejects NaN.
        import json
        path.write_text(json.dumps(raw))
    before = deepcopy((args['notes'], args['clock'], args['report']))
    with pytest.raises(ValueError):
        vocal_syllables.refine(**args)
    assert (args['notes'], args['clock'], args['report']) == before


def test_cancel_before_optional_fft_is_not_an_evidence_failure(tmp_path):
    def cancel():
        raise Cancelled()
    with pytest.raises(Cancelled):
        vocal_syllables.refine(**{**take(tmp_path), 'check': cancel})


def test_an_ostinato_can_move_as_a_whole_but_not_take_the_next_sung_phrase():
    from types import SimpleNamespace
    from server.vocal_patterns import opening_length
    from server.vocal_sequence import Syllable
    field = SimpleNamespace(t=np.arange(200), vowel=np.zeros((3, 200, 10)))
    def voice(i, p):
        return Syllable(i, i+2, p, f'n{i}')
    cell = [72, 74, 75, 77, 74, 75, 72, 72]
    loop = [voice(i*2, pitch) for i, pitch in enumerate(cell*2)]
    solo = [voice(96+i*2, 55+i%6) for i in range(52)]
    assert opening_length(field, loop+solo) == len(loop)
    bridge = [voice(32+i*2, 68-i) for i in range(16)]
    assert opening_length(field, loop+bridge+solo) == 0
    field.vowel[0, 16:32] = 8
    assert opening_length(field, loop+solo) == 0


def test_a_return_requires_current_evidence_and_an_unbroken_chain_of_known_attacks(tmp_path):
    from server.lead_ownership import _recovered, RECOVERY_VERSION
    args = take(tmp_path)
    before, timing = args['notes'], args['clock']
    events = [dict(noteId=n['id'], midi=n['midi'], startBeat=n['start'], endBeat=n['start']+n['duration'],
                   sourceIds=r['sourceIds'], startSeconds=r['sourceStartSeconds'], endSeconds=r['sourceEndSeconds'])
              for n, r in zip(before[28:31], timing[28:31])]
    report = args['report']
    report['phraseRecovery'] = dict(events=events, referenceNotesUsed=False, version=RECOVERY_VERSION,
                                    phrases=[dict(startSeconds=5, endSeconds=10, noteCount=3)])
    args['report']['refrainSwitches'] = [dict(events=events)]
    notes, clock, _, update = vocal_syllables.refine(**args)
    assert update['phraseRecovery']['events'][2]['endSeconds'] == clock[31]['sourceStartSeconds']
    assert update['refrainSwitches'][0]['events'] == update['phraseRecovery']['events']
    quality = dict(leadRecoveryVersion=RECOVERY_VERSION, leadRecoveredNotes=3)
    project = dict(source=dict(analysis=dict(quality=quality)))
    evidence = dict(timing=clock, phraseRecovery=update['phraseRecovery'])
    expected = {e['noteId'] for e in events}
    assert _recovered(project, dict(notes=notes), evidence) == expected
    notes[30]['midi'] += 1
    assert not _recovered(project, dict(notes=notes), evidence)
    notes[30]['midi'] -= 1
    # A spectral-only onset or just two surviving peers is insufficient.
    for peers, kind in [(expected, 'spectral'), (sorted(expected)[:2], 'decoder'), (expected, 'decoder')]:
        clock[31]['onsetEvidence'] = kind
        proof = {notes[31]['id']: dict(peers=sorted(peers))}
        current = vocal_syllables._receipts(report, {n['id']: n for n in before},
                                            {r['noteId']: r for r in timing}, notes, clock, proof)
        assert len(current['phraseRecovery']['events']) == 3+int(kind == 'decoder' and len(peers) >= 3)
    # The first new return must not become a witness for the second.
    proof[notes[32]['id']] = dict(peers=[*sorted(expected)[:2], notes[31]['id']])
    current = vocal_syllables._receipts(report, {n['id']: n for n in before},
                                        {r['noteId']: r for r in timing}, notes, clock, proof)
    assert {e['noteId'] for e in current['phraseRecovery']['events']} == expected | {notes[31]['id']}
    events[0]['startSeconds'] += .01
    with pytest.raises(ValueError, match='Stale phrase identity'):
        vocal_syllables.refine(**args)


def test_opening_rhythm_requires_local_attacks_with_the_exposed_vowel_colour():
    from types import SimpleNamespace
    from server.vocal_patterns import opening_pulses

    size = (3, 96)
    data = SimpleNamespace(raw=np.zeros(size), voiced=np.zeros((*size, 12)),
                           activity=np.zeros(size), novel=np.zeros(size), peak=np.zeros(size),
                           curve=np.zeros((*size, 6)), vowel=np.full((*size, 4), 8.))
    figure = [SimpleNamespace(start=46)]
    beats = np.arange(2, 90, 4)
    data.raw[:, beats] = 67
    data.peak[:, beats] = beats * .12
    data.vowel[2, beats] = 0.
    data.activity[2, beats] = 12.
    data.novel[2, beats] = 9.
    data.activity[2, 58] = 0.  # Timbre repeats, no new attack.
    data.vowel[2, 66] = 8.  # Loud attack, different sound.
    observed = opening_pulses(data, figure, 90)
    assert [p['start']*4 for p in observed] == [v for v in beats if v > 46 and v not in (58, 66)]
    assert opening_pulses(data, figure, 96) == observed
    assert not opening_pulses(data, figure, 97)
    data.voiced[2, beats] = 67.
    assert not opening_pulses(data, figure, 90)


def test_each_syllable_of_a_return_needs_its_own_recording_evidence():
    from types import SimpleNamespace
    from server.vocal_patterns import Cadence, word_attacks

    shape = (3, 12)
    field = SimpleNamespace(voiced=np.full((*shape, 9), 64.), raw=np.zeros(shape),
                            core=np.full(shape, 64.), novel=np.zeros(shape), activity=np.zeros(shape))
    group = Cadence(2, 6, 9, 11, 64)
    field.raw[:, [2, 4, 6]] = 64
    assert word_attacks(field, group) == [2, 4, 6]
    field.novel[0, 3] = 7
    assert word_attacks(field, group) == [2, 3, 4, 6]
    # An unvoiced articulation may belong with the following pitched vowel.
    field.core[:, 5] = 0
    field.voiced[:, 5] = 0
    field.activity[0, 5] = 11
    field.novel[0, 5] = 8
    assert word_attacks(field, group) == [2, 3, 4, 5, 6]
    # This time the singer varies the tune in an otherwise identical return.
    field.raw[:, 3] = 66
    field.voiced[:, 3] = 66
    field.core[:, 3] = 66
    assert not word_attacks(field, group)


def test_two_contours_protect_a_short_pitch_even_when_the_neighbour_is_more_common():
    from types import SimpleNamespace
    from server.vocal_sequence import Line
    from server.vocal_articulation import _centres

    events = [dict(id=f'n{i}', start=i/2, duration=.5, midi=62 if i == 8 else 63) for i in range(17)]
    line = Line(events)
    f = SimpleNamespace(voiced=np.full((3, 36, 10), 63.), raw=np.zeros((3, 36)), core=np.full((3, 36), 63.))
    f.voiced[:, 16:18] = 0
    f.voiced[:, 16, :4] = 62.2
    f.core[:, 16] = 62.2
    _centres(f, line)
    assert line.slots[16].midi == 62


def test_a_sustained_lead_is_not_outvoted_by_its_own_mixture():
    from types import SimpleNamespace
    from server.vocal_sequence import Line, _crossings

    f = SimpleNamespace(t=np.arange(4), raw=np.full((3, 4), 60.), core=np.full((3, 4), 60.),
                        voiced=np.full((3, 4, 13), 60.), activity=np.full((3, 4), 16.))
    f.raw[1] = f.core[1] = f.voiced[1] = 67.
    notes = [dict(id='lead', start=.25, duration=.5, midi=67)]
    line = Line(notes)
    _crossings(f, line)
    assert line.slots[1].midi == 67
    f.voiced[1] = 0.
    f.core[1] = 0.
    line = Line(notes)
    _crossings(f, line)
    assert line.slots[1].midi == 60


@pytest.mark.parametrize('variation', ['moving', 'pitched', 'stable', 'gap', 'one-stem', 'slur'])
def test_fast_spoken_pickup_needs_independent_attacks_and_motion(variation):
    from types import SimpleNamespace
    from server.vocal_articulation import percussive_words
    from server.vocal_sequence import Line

    notes = [dict(id=f's{i}', start=i/4, duration=.25, midi=61+i) for i in range(4)]
    voice = np.zeros((3, 6, 12))
    voice[:2, :4, :4] = np.arange(61, 65)[:, None]
    raw = voice[:, :, 0].copy()
    if variation != 'stable':
        voice[1, 1, :4] = [63.7, 62.5, 61.4, 60.5]
    if variation == 'pitched':
        voice[0, 2, :] = 63.
    if variation == 'gap':
        notes[2]['start'] = 1.25
    if variation == 'one-stem':
        raw[0, 1] = 0.
    if variation == 'slur':
        notes[1]['slurTo'] = 's2'
    f = SimpleNamespace(raw=raw, voiced=voice, activity=np.full((3, 6), 20.), step=.125)
    line = Line(notes)
    percussive_words(f, line)
    assert [n.midi for n in line.slots.values()] == list(range(61, 65))
    assert [n.spoken for n in line.slots.values()] == [variation == 'moving'] * 4
