"""Counterexamples are made from independent tones, not a reference arrangement."""
from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest

from server.backing_spectrum import BASE, TOP, FPS
from server.vocal_layers import decode
from server.upper_turns import stacked_turns


@pytest.mark.parametrize('shift', [0, 4])
def test_backing_stack_needs_two_live_fundamentals_and_independent_partials(shift):
    tracks = {k: np.zeros((FPS*2, TOP-BASE+1)) for k in
              ('lead', 'vocals', 'backing', 'original', 'instrument')}
    tune = [line(str(i), i, 1, m+shift) for i, m in enumerate([58, 60, 62])]
    upper = [62+shift, 64+shift, 65+shift]
    for n, m in zip(tune, upper):
        clock = (np.arange(FPS*2)/FPS-.2)*2
        mask = (clock >= n['start']) & (clock < n['start']+1)
        for k in ('lead', 'vocals', 'original'):
            tracks[k][mask, n['midi']-BASE] = 4
        for k in ('backing', 'vocals', 'original'):
            tracks[k][mask, m-BASE] = 4
            tracks[k][mask, m-BASE+12] = 2
    def run():
        return stacked_turns(tune, tracks, .2, .5, 1., {m % 12 for m in upper}, lambda: None)
    found, = run()
    assert [n['midi'] for n in found] == upper
    assert found[0]['sourceStartMs'] >= 200
    for k, offset in [('backing', -12), ('instrument', 0), ('lead', 0), ('vocals', 12)]:
        old = tracks[k].copy()
        tracks[k][:, upper[1]-BASE+offset] = 0 if offset == 12 else 5
        assert not run()
        tracks[k] = old
    tune[1]['origin'] = 'manual'
    assert not run()
    assert not stacked_turns(tune, {}, 0, .5, 1., set(), lambda: None)


def test_stack_same_pitch_only_reattacks_after_a_release_in_both_vocal_tracks():
    tracks = {k: np.zeros((FPS*3, TOP-BASE+1)) for k in
              ('lead', 'vocals', 'backing', 'original', 'instrument')}
    tune = [line(str(i), i, 1, m) for i, m in enumerate([58, 60, 61])]
    for n, m in zip(tune, [62, 65, 65]):
        idx = slice(round(n['start']*.6*FPS), round((n['start']+1)*.6*FPS))
        for k in ('lead', 'vocals', 'original'):
            tracks[k][idx, n['midi']-BASE] = 4
        for k in ('backing', 'vocals', 'original'):
            tracks[k][idx, m-BASE] = 4
            tracks[k][idx, m-BASE+12] = 2
    def split():
        found, = stacked_turns(tune, tracks, 0, .6, 1., {2, 5}, lambda: None)
        return found[-1].get('reattack')
    assert not split()
    tracks['backing'][round(1.2*FPS), 65-BASE] = 0
    assert not split()
    tracks['vocals'][round(1.2*FPS), 65-BASE] = 0
    assert split()


def line(label, start, duration, pitch, **extra):
    return dict(id=label, midi=pitch, start=start, duration=duration, velocity=.7, origin='transcribed',
                sourceStartMs=round(500 * start), sourceEndMs=round(500 * (start + duration)), **extra)


def example(melody, backing, *, reverse=False, frames=120):
    """Each hypothesis has real f0 times, GAME attacks and a separate spectral witness."""
    signals = {key: np.zeros((frames, TOP - BASE + 1)) for key in ('original', 'vocals', 'lead', 'backing')}
    contours = {}
    for key, notes in (('lead', melody), ('backing', backing)):
        pitch = np.full(frames, np.nan)
        for note in notes:
            # The spectrum is sampled at frame centres t=k/FPS. Simulate
            # each source on its half-open recording interval.
            seconds = np.arange(frames) / FPS
            sl = (seconds >= note['start']/2) & (seconds < (note['start']+note['duration'])/2)
            midi = note['midi']
            pitch[sl] = midi
            for k in ('vocals', 'original', key):
                signals[k][sl, midi-BASE] += 12
        contours[key] = pitch
    if reverse:
        for bank in (signals, contours):
            bank['lead'], bank['backing'] = bank['backing'], bank['lead']
    pair = dict(lead=backing if reverse else melody, backing=melody if reverse else backing)
    project = dict(timeSignature=[4, 4], measures=3, tempo=120, source={'analysis': {
        'rhythm': {'bpm': 120, 'offsetSeconds': 0}}},
        parts=[{'role': 'lead', 'id': 'game-vocals', 'notes': melody},
               {'role': 'harmony', 'id': 'harmony-backing', 'notes': pair['backing']}])
    return project, pair, signals, contours


@pytest.mark.parametrize('direction', [1, -1])
@pytest.mark.parametrize('issue', ['clear', 'parallel', 'harmonic', 'recording', 'solo', 'delay', 'manual', 'gap'])
def test_contrary_fundamentals_can_share_attacks_but_not_an_octave_or_a_clock_error(direction, issue, monkeypatch):
    from server import vocal_counterpoint

    # The partner decoder followed the dominant pitch, despite a second
    # fundamental on every vowel. Do not rewrite its archived notation.
    primary, answer = [57, 59, 62, 64], [66, 63, 60, 57]
    if direction < 0:
        primary, answer = answer, primary
    if issue == 'parallel':
        answer = [p+4 for p in primary]
    if issue == 'harmonic':
        answer[1] = primary[1]+12
    lead, guide = ([line(k+str(i), i*.5, .5, p) for i, p in enumerate(seq)]
                   for k, seq in [('l', primary), ('b', answer)])
    project, pair, tracks, curves = example(lead, guide)
    project['source']['analysis']['quality'] = {'syllableVersion': 'vocal-syllables-1'}
    for a, b in zip(lead, guide):
        b['midi'] = a['midi']
    if issue == 'recording':
        tracks['original'][:, answer[1]-BASE] = 0
    if issue == 'delay':
        guide[1]['sourceStartMs'] += 90
    if issue == 'manual':
        lead[1]['origin'] = 'manual'
    dense = [np.repeat(curves[s], 4) for s in ('lead', 'backing')]
    if issue == 'solo':
        dense[1] = dense[0].copy()
    if issue == 'gap':
        dense[1][25:50:2] = np.nan  # scattered evidence is not a sung interval
    monkeypatch.setattr(vocal_counterpoint, 'joint_contours', lambda *_: dense)
    snapshot = deepcopy(project)
    got = decode(project, pair, tracks, curves, directory=object())
    assert snapshot == project
    duets = [p for p in got['phrases'] if p['branch'] == 'paired']
    if issue != 'clear':
        assert not duets
        return
    p, = duets
    assert [n['midi'] for n in p['notes']] == answer
    assert [n['midi'] for n in p['backingAnchors']] == primary
    assert [n['sourceStartMs'] for n in p['notes']] == [n['sourceStartMs'] for n in guide]


@pytest.mark.parametrize('issue', ['distinct', 'mask', 'spill', 'one guide', 'wrong clock', 'harmonics', 'solo', 'cut'])
def test_upper_answer_needs_a_chain_of_simultaneous_independent_pitches(issue):
    low = [line(f'm{i}', i, 1, 51) for i in range(3)]
    pitches = [63, 70, 63] if issue == 'harmonics' else [66, 64, 62]
    high = [line(f'h{i}', i, 1, p) for i, p in enumerate(pitches)]
    project, pair, tracks, contours = example(low, high, reverse=True)
    project['source']['analysis']['quality'] = {'syllableVersion': 'vocal-syllables-1'}
    tracks['residual'] = np.zeros_like(tracks['original'])
    if issue == 'mask':
        tracks['original'][:, pitches[1]-BASE] = 0
    if issue == 'spill':
        tracks['residual'][:] = 10*tracks['lead']
    if issue == 'cut':
        tracks['residual'] = tracks['residual'][:4]
    if issue == 'one guide':
        contours['lead'][13:25] = np.nan
    if issue == 'wrong clock':
        high[1]['sourceStartMs'] += 500
    if issue == 'solo':
        tracks['backing'][:] = 0
    before = [dict(n) for n in low]
    result = decode(project, pair, tracks, contours)
    assert low == before
    if issue != 'distinct':
        assert 'upperTurns' not in result
        return
    turn, = result['upperTurns']
    assert [n['midi'] for n in turn['notes']] == pitches
    assert [n['id'] for n in turn['anchors']] == ['m0', 'm1', 'm2']
    assert [n['id'] for n in turn['notes']] == ['h0', 'h1', 'h2']
    assert all(n['independentFrames'] >= 10 for n in turn['notes'])


@pytest.mark.parametrize('issue', [None, 'stale', 'moved', 'same', 'speech', 'lost', 'protected'])
def test_repeated_melody_does_not_throw_away_an_independently_sung_answer(issue):
    from server.refrain import OVERLAP_VERSION

    tune = [line('m'+str(i), i, 1, p) for i, p in enumerate([55,55,59,56])]
    other = [line('v'+str(i), i, 1, p) for i, p in enumerate([65,63,64,65])]
    project, pair, tracks, curves = example(tune, other, reverse=True)
    events = [dict(noteId=n['id'], midi=n['midi'], startBeat=n['start'], endBeat=n['start']+1) for n in tune]
    receipt = dict(method=OVERLAP_VERSION, events=events)
    if issue == 'stale':
        events[0]['midi'] += 1
    if issue == 'moved':
        events[1]['startBeat'] += .1
    if issue == 'same':
        receipt['method'] = 'refrain-switch-1'
    if issue == 'speech':
        tune[1]['vocalDelivery'] = 'spoken'
    if issue == 'lost':
        tracks['original'][:] = 0
    if issue == 'protected':
        tune[0]['origin'] = 'manual'
    recovered = decode(project, pair, tracks, curves, switches=[receipt])
    if issue:
        assert recovered == decode(project, pair, tracks, curves)
    else:
        assert not any(p['kind'] == 'duet' for p in decode(project, pair, tracks, curves)['phrases'])
        partner, = [p for p in recovered['phrases'] if p['kind'] == 'duet']
        assert [n['id'] for n in partner['notes']] == [n['id'] for n in other]
        assert min(n['pairedFrames'] for n in partner['notes']) >= 3


@pytest.mark.parametrize('issue', [None, 'no-overlap', 'harmonic', 'spill', 'gap', 'no-recording', 'one-frame', 'different'])
def test_exposed_answer_between_syllables_needs_a_confirmed_neighbor(issue):
    from server.refrain import OVERLAP_VERSION

    tune = [line('hook1',0,1,59), line('hook2',1,1,57)]
    reply = [line('first',0,1,76), line('tail',1,1,76)]
    if issue == 'different':
        reply[1]['midi'] = 74
    if issue == 'harmonic':
        tune[0]['midi'] = 57
    if issue == 'gap':
        reply[0]['duration'] = .25
        reply[0]['sourceEndMs'] = 125
    p, pair, tracks, curves = example(tune, reply, reverse=True)
    boundary = 0 if issue=='no-overlap' else round(FPS/2)
    curves['backing'][boundary:] = np.nan
    for layer in ['vocals','original','backing']:
        tracks[layer][boundary:,57-BASE] = 0
    if issue=='spill':
        tracks['backing'][boundary:,76-BASE] = tracks['lead'][boundary:,76-BASE]
    if issue=='no-recording':
        tracks['original'][boundary:] = 0
    if issue == 'one-frame':
        curves['lead'][boundary+1:] = np.nan
    events = [dict(noteId=n['id'], midi=n['midi'], startBeat=n['start'], endBeat=n['start']+1) for n in tune]
    receipt = dict(method=OVERLAP_VERSION, events=events)
    result = decode(p,pair,tracks,curves,switches=[receipt])
    partners = [n for row in result['phrases'] if row['kind']=='duet' for n in row['notes']]
    if issue:
        assert not any(n['id']=='tail' for n in partners)
    else:
        assert [n['id'] for n in partners] == ['first','tail']
        assert partners[0]['pairedFrames'] > 0
        assert partners[1]['pairedFrames'] == 0
        assert not any(key.startswith('_') for n in partners for key in n)


@pytest.mark.parametrize('reverse', [False, True])
def test_independent_release_across_notes_and_branch_swap(reverse):
    args = example([line('a', 0, 1, 60), line('b', 1, 1, 62), line('c', 2, 1, 64)],
                   [line('x', .5, 1.5, 67), line('y', 2, 1, 69)], reverse=reverse)
    original = deepcopy(args[0])
    data = decode(*args)
    assert args[0] == original
    phrase, = data['phrases']
    assert phrase['kind'] == 'duet'
    assert phrase['branch'] == ('lead' if reverse else 'backing')
    assert [n['id'] for n in phrase['anchors']] == ['a', 'b', 'c']
    assert [(n['id'], n['start'], n['duration']) for n in phrase['notes']] == [('x', .5, 1.5), ('y', 2, 1)]
    assert all(n['pairedFrames'] >= 8 for n in phrase['notes'])


@pytest.mark.parametrize('problem', ['unison', 'harmonic', 'no-f0', 'no-vocal', 'no-original',
                                     'instrument', 'delayed-copy', 'too-short', 'uncorroborated-solo'])
def test_no_duet_from_a_single_singer_or_an_unwitnessed_layer(problem):
    melody = [line('a', 0, 1, 60), line('b', 1, 1, 62)]
    other = [line('x', 0, 1, 67), line('y', 1, 1, 69)]
    if problem in ('unison', 'harmonic', 'delayed-copy'):
        offset = .25 if problem == 'delayed-copy' else 0
        other = [line(n['id']+'copy', n['start']+offset, 1, n['midi']+(12 if problem == 'harmonic' else 0))
                 for n in melody]
    if problem == 'too-short':
        other = [line('x', .5, .095, 67)]
    p, pair, spectra, contours = example(melody, other)
    if problem == 'no-f0':
        contours['backing'][:] = np.nan
    if problem == 'no-vocal':
        spectra['vocals'][:, 67-BASE:] = 0
    if problem == 'no-original':
        spectra['original'][:, 67-BASE:] = 0
    if problem == 'instrument':
        spectra['instrument'] = spectra['backing'] * 10
    if problem == 'uncorroborated-solo':
        contours['lead'][:] = np.nan
        spectra['vocals'][:, :65-BASE] = 0
    assert decode(p, pair, spectra, contours)['phrases'] == []


def test_single_octave_needs_a_distinct_attack_and_register_evidence():
    melody = [line('a', 0, 3, 60)]
    args = example(melody, [line('upper', 1, 1, 72)])
    assert decode(*args)['phrases'][0]['kind'] == 'duet'
    # A strong harmonic in both branches with no independent separation.
    args[2]['lead'][:, 72-BASE] = 12
    args[2]['backing'][:, 60-BASE] = 12
    assert not decode(*args)['phrases']


def interrupted(primary=69, *, printed='adlib', **changes):
    """Two overlapping jobs. The moving answer wins the mono transcription.
    The lead branch can only hear the hold clearly once the answer stops."""
    from server.vocal_registers import _regions, reconcile
    support = 126-primary
    fg = ([line('other', 0, 6, support)] if printed == 'pad' else
          [line('move', 1, .5, 62), line('turn', 1.5, 1, 64)])
    fg[0].update(changes)
    backing = [line('b', 0, 6, support)]
    p, pair, tracks, contour = example(fg, backing)
    frames = np.zeros((90, 18, 6), bool)
    frames[10:62, 17] = True
    frames[10:62, 17, 4] = primary == 69
    clock = [dict(noteId=n['id'], sourceStartSeconds=n['sourceStartMs']/1000,
                  sourceEndSeconds=n['sourceEndMs']/1000) for n in fg]
    tune, registers = reconcile(fg, clock, p['source']['analysis']['rhythm'], _regions(frames), backing)
    assert tune == fg and not registers['pairs']
    for name in ('original', 'vocals', 'lead'):
        tracks[name][12:64, primary-BASE] = 8.
    contour['lead'][42:64] = primary
    return p, pair, tracks, contour, registers


@pytest.mark.parametrize('primary', [57, 69])
def test_a_held_melody_can_cross_an_independently_moving_answer(primary):
    p, pair, tracks, contours, report = interrupted(primary)
    before = deepcopy(p)
    result = decode(p, pair, tracks, contours, registers=report)
    layer, = [r for r in result['phrases'] if r['branch'] == 'stereo']
    assert layer['kind'] == 'duet' and layer['register']['main'] == primary
    assert layer['register']['guideId'] == 'b'
    assert [n['id'] for n in layer['anchors']] == ['move', 'turn']
    n, = layer['notes']
    assert n['midi'] == primary and n['id'] != 'b'
    assert .75 <= n['start'] <= 1.25 and 4.75 <= n['start']+n['duration'] <= 5.25
    assert n['sourceStartMs'] >= 400 and n['sourceEndMs'] <= 2600
    assert p == before


@pytest.mark.parametrize('change', ['manual', 'spoken', 'words', 'same', 'moved', 'silent',
                                    'weak', 'wrong', 'late', 'clock', 'no-pad'])
def test_no_held_melody_from_just_a_lower_guide_or_stale_decision(change):
    overrides = dict(manual={'origin':'manual'}, spoken={'vocalDelivery':'spoken'}, words={'lyric':'ba'})
    p, pair, tracks, contours, report = interrupted(**overrides.get(change, {}))
    if change == 'same':
        p['parts'][0]['notes'][0]['midi'] = 69
    if change == 'moved':
        p['parts'][1]['notes'][0]['start'] += 2
    if change == 'silent':
        tracks['original'][:] = 0
    if change == 'weak':
        contours['lead'][43:] = np.nan
    if change == 'wrong':
        contours['lead'][:] = 57
    if change == 'no-pad':
        contours['backing'][:] = np.nan
    if change == 'late':
        contours['backing'][41:65] = np.nan
    if change == 'clock':
        pair['backing'][0]['sourceEndMs'] = 400
    data = decode(p, pair, tracks, contours, registers=report)
    assert not any(l['branch'] == 'stereo' for l in data['phrases'])


@pytest.mark.parametrize('primary', [57, 69])
@pytest.mark.parametrize('edge', ['start', 'release'])
@pytest.mark.parametrize('drop', ['', 'original', 'lead', 'second', 'wrong', 'outside', 'breath'])
def test_premature_register_cut_requires_two_live_tracks(primary, edge, drop):
    from server.vocal_registers import _regions, reconcile
    support = 126-primary
    fg, bg = line('pad', 0, 7, support), line('b', 0, 7, support)
    p, pair, tracks, contours = example([fg], [bg])
    features = np.zeros((88, 18, 6), bool)
    features[27:56, 17] = True
    features[27:56, 17, 4] = primary > support
    edge_slice = slice(6, 30) if edge == 'start' else slice(56, 81)
    for name in ('original', 'vocals', 'lead'):
        tracks[name][29:58, primary-BASE] = 8.
        tracks[name][edge_slice, primary-BASE] = 8.
    contours['lead'][29:58] = primary
    contours['lead'][edge_slice] = primary
    mask = slice(6, 29) if edge == 'start' else slice(58, 81)
    if drop in ('original', 'lead'):
        tracks[drop][mask, primary-BASE] = 0.
    if drop == 'second':
        contours['backing'][mask] = np.nan
    if drop == 'wrong':
        contours['lead'][mask] = support+4
    if drop == 'breath':
        gap = slice(20, 29) if edge == 'start' else slice(58, 68)
        contours['lead'][gap] = np.nan
    a, b = (1.1, 2.34) if drop == 'outside' else (0, 3.5)
    clock = [dict(noteId='pad', sourceStartSeconds=a, sourceEndSeconds=b)]
    tune, report = reconcile([fg], clock, p['source']['analysis']['rhythm'], _regions(features), [bg])
    assert tune == [fg] and not report['pairs']
    before = deepcopy(report)
    result = decode(p, pair, tracks, contours, registers=report)
    item, = [r for r in result['phrases'] if r['branch'] == 'stereo']
    n, = item['notes']
    assert report == before
    assert item['register']['distinctFrames'] == report['holds'][0]['distinctFrames']
    assert n['pairedFrames'] == report['holds'][0]['pairedFrames'] and n['midi'] == primary
    if drop or edge == 'release':
        assert n['sourceStartMs'] >= 1100
    else:
        assert 200 <= n['sourceStartMs'] <= 340 and n['start'] <= .75
    if drop or edge == 'start':
        assert n['sourceEndMs'] <= 2340
    else:
        assert 3130 <= n['sourceEndMs'] <= 3260 and n['start']+n['duration'] >= 6.25


@pytest.mark.parametrize('loss,continuous', [
    ('masked', True), ('unvoiced', False), ('partner', False), ('silence', False),
    ('lead-turn', False), ('sustained', False), ('no-attack', False),
])
def test_only_a_masked_estimate_inside_a_sung_vowel_can_be_joined(loss, continuous):
    p, pair, tracks, contours, report = interrupted(printed='pad')
    fg = report['holds'][0]['main']
    contours['lead'][:29] = fg
    for name in ('original', 'vocals', 'lead'):
        tracks[name][:29, fg-BASE] = 5.
    # The separator briefly loses the loudest partial during the lead.
    tracks['lead'][7:10, fg-BASE] = 0.
    if loss == 'unvoiced':
        tracks['vocals'][8, fg-BASE] = 0.
    if loss == 'partner':
        contours['backing'][8] = np.nan
    if loss == 'silence':
        tracks['original'][8, fg-BASE] = 0.
    if loss == 'lead-turn':
        contours['lead'][7:10] = fg-2
    if loss == 'sustained':
        tracks['lead'][5:10, fg-BASE] = 0.
    if loss == 'no-attack':
        tracks['lead'][:10, fg-BASE] = 0.
    result = decode(p, pair, tracks, contours, registers=report)
    item, = [r for r in result['phrases'] if r['branch'] == 'stereo']
    n, = item['notes']
    assert (n['sourceStartMs'] == 0) is continuous
    assert item['register']['contourFrames'] <= (n['sourceEndMs']-n['sourceStartMs'])/40-2


@pytest.mark.parametrize('primary', [57, 69])
@pytest.mark.parametrize('change', ['', 'breath', 'delay', 'role', 'only-one-end', 'guide', 'no-dry-voice'])
def test_occluding_answer_does_not_end_the_confirmed_foreground(primary, change):
    from server.vocal_registers import _regions, reconcile
    q = 126-primary
    fg, bg = line('low', 0, 7, q), line('b', 0, 7, q)
    p, pair, tracks, contours = example([fg], [bg])
    # The separated lead follows an answer in the middle. In the
    # recording, two independent tunings persist through that answer.
    features = np.zeros((86, 18, 6), bool)
    mask = features[:, 17]
    mask[:64] = True
    mask[:64, 4] = primary > q
    mask[:34, 2] = False
    mask[11:23:2, 2] = True
    mask[27, [3, 5]] = False
    for k in ('original', 'vocals', 'lead'):
        tracks[k][3:66, primary-BASE] = 8.
    contours['lead'][3:66] = primary
    contours['lead'][13:25] = primary+4
    tracks['lead'][13:25, primary-BASE] = 0
    if change == 'breath':
        mask[18, 0] = False
    if change == 'delay':
        mask[11:23, 3] = False
    if change == 'role':
        mask[11:23, 4] = primary < q
    if change == 'only-one-end':
        mask[17:23, 3] = False
    if change == 'guide':
        contours['backing'][16] = np.nan
    if change == 'no-dry-voice':
        tracks['vocals'][22, primary-BASE] = 0
    regions = _regions(features, contours['lead'][2:88])
    clock = [dict(noteId='low', sourceStartSeconds=0, sourceEndSeconds=3.5)]
    tune, report = reconcile([fg], clock, p['source']['analysis']['rhythm'], regions, [bg])
    assert tune == [fg] and not report['pairs']
    result = decode(p, pair, tracks, contours, registers=report)
    item, = [r for r in result['phrases'] if r['branch'] == 'stereo']
    n, = item['notes']
    assert n['midi'] == primary
    assert n['sourceStartMs'] == (1000 if change else 120)
    assert n['pairedFrames'] == report['holds'][0]['pairedFrames']
    heard = contours['lead'][round(n['sourceStartMs']/40):int(np.ceil(n['sourceEndMs']/40))]
    assert item['register']['contourFrames'] == int(np.count_nonzero(heard == primary))


def test_harmony_colouring_is_not_automatically_a_solo():
    args = example([line('a', 0, 1, 60), line('b', 1, 1, 62)],
                   [line('x', 0, 1, 64), line('y', 1, 1, 65)])
    assert decode(*args)['phrases'][0]['kind'] == 'harmony'


def test_response_needs_a_phrase_and_does_not_extend_the_foreground():
    args = example([line('a', 0, 1, 60), line('b', 4, 1, 62)],
                   [line('x', 1.5, .5, 67), line('y', 2, .75, 65)])
    data = decode(*args)
    assert [p['kind'] for p in data['phrases']] == ['response']
    assert data['phrases'][0]['anchors'] == []
    args = example(args[0]['parts'][0]['notes'], [line('x', 1.5, 1, 67)])
    assert not decode(*args)['phrases']


def test_failure_of_optional_layers_does_not_erase_the_existing_sung_cues(tmp_path, monkeypatch):
    from server import backing_harmony, backing_phrases, vocal_layers
    from server.storage import Cancelled
    args = example([line('a', 0, 1, 60)], [])
    p = args[0]
    p['source']['analysis']['quality'] = {'arrangementDraftVersion': 'recording-arrangement-draft-1'}
    for name in ('original', 'stem-lead'):
        (tmp_path / (name+'.wav')).touch()
    status = SimpleNamespace(check_cancelled=lambda: None, update=lambda *args: None)
    monkeypatch.setattr(backing_phrases, 'read_tracks', lambda **kw: args[2])
    monkeypatch.setattr(backing_phrases, 'decode', lambda *a: {'phrases': [{'notes': []}]})
    audit = {}
    updated = backing_harmony.attach_phrases(tmp_path, p, audit, status)
    assert updated['source']['analysis']['backingPhrases']['phrases']
    assert audit['independentVocals']['status'] == 'unavailable'
    def cancelled(*a, **kw):
        raise Cancelled()
    monkeypatch.setattr(vocal_layers, 'analyze', cancelled)
    with pytest.raises(Cancelled):
        backing_harmony.attach_phrases(tmp_path, p, {}, status)


def test_stereo_register_reuses_only_the_heard_portion_of_the_pad():
    from server.vocal_registers import VERSION, reconcile
    main = line('hook', 0, 4, 60)
    pad = line('pad', 0, 6, 60)
    p, pair, signals, contours = example([main], [pad], frames=240)
    region = dict(start=.35, end=1.96, main=72, support=60, pairedFrames=27, supportFrames=30,
                  centre=list(range(48)), distinctFrames=12)
    melody, registers = reconcile([main], [{'noteId': 'hook', 'sourceStartSeconds': 0,
                                           'sourceEndSeconds': 2}], dict(bpm=120, offsetSeconds=0),
                                  [region], [pad])
    p['parts'][0]['notes'] = melody
    assert registers['version'] == VERSION and melody[0]['midi'] == 72
    data = decode(p, pair, signals, contours, registers=registers)
    layer, = data['phrases']
    assert layer['register'] == {'main': 72, 'distinctFrames': 12}
    note, = layer['notes']
    assert (note['id'], note['midi'], note['start'], note['duration']) == ('pad', 60, .75, 3.25)
    assert layer['backingAnchors'][0]['duration'] == 6
    assert layer['anchors'][0]['midi'] == 72
    melody[0]['midi'] = 62
    assert all('register' not in l for l in decode(p, pair, signals, contours, registers=registers)['phrases'])


def test_signed_branch_job_and_pitch_clock_reach_arrangement_draft(tmp_path, monkeypatch):
    from server import backing_harmony, backing_phrases
    from server.branch_score_review import VERSION
    from server.storage import atomic_json
    from server.vocal_layers import analyze

    p, pair, signals, contours = example([line('a', 0, 2, 60)], [line('x', .5, 1, 67)])
    p['source']['analysis']['quality'] = {'arrangementDraftVersion': 'recording-arrangement-draft-1',
                                          'foregroundStatus': 'measured'}
    for side, name in [('lead', 'branch-scores'), ('backing', 'backing')]:
        d = tmp_path/name
        d.mkdir()
        pitch = np.repeat(contours[side], 4)
        np.savez(d/'vocals-fcpe.npz', time=np.arange(len(pitch))*.01,
                 f0=np.nan_to_num(440*2**((pitch-69)/12)), activation=np.ones_like(pitch))
    header = dict(version=VERSION, status='ready', bpm=120, offsetSeconds=0, timeSignature=[4, 4],
                  steps=8, uploadSha256='f'*64)
    atomic_json(tmp_path/'branch-scores/result.json', {**pair, **header})
    atomic_json(tmp_path/'request.json', {'uploadSha256': 'f'*64})
    for name in ('original', 'stem-lead'):
        (tmp_path/(name+'.wav')).touch()
    status = SimpleNamespace(check_cancelled=lambda: None, update=lambda *args: None)
    monkeypatch.setattr(backing_phrases, 'read_tracks', lambda **kw: signals)
    monkeypatch.setattr(backing_phrases, 'decode', lambda *a: None)
    p['source']['analysis']['backingHarmony'] = {'status': 'complete'}
    p['source']['analysis']['transforms'] = []
    result = backing_harmony.finish_phrases(tmp_path, p, status)
    a = result['source']['analysis']
    assert a['independentVocals']['phrases'][0]['notes'][0]['id'] == 'x'
    assert a['backingHarmony']['independentVocals']['notes'] == 1
    assert a['quality']['independentVocalStatus'] == 'measured'
    assert result['parts'] == p['parts']
    assert 'independentVocals' not in p['source']['analysis']
    for key, invalid in [('bpm', 125), ('uploadSha256', 'e'*64), ('steps', 2)]:
        atomic_json(tmp_path/'branch-scores/result.json', {**pair, **header, key: invalid})
        with pytest.raises(ValueError):
            analyze(tmp_path, p, signals, lambda: None)
    retry = backing_harmony.finish_phrases(tmp_path, result, status)['source']['analysis']
    assert retry['quality']['independentVocalStatus'] == 'unavailable'
    assert 'independentVocals' not in retry


@pytest.mark.parametrize('case', ['bend', 'ordinary', 'leak', 'scattered', 'no original', 'octave', 'missing f0'])
def test_bend_can_converge_on_a_distinct_sung_voice_only_after_sounding_together(case):
    melody = [line('bend', 0, 1, 62)]
    p, pair, tracks, contours = example(melody, [line('other', 0, 1, 58)])
    for name in ('lead', 'vocals', 'original'):
        tracks[name][:, 62-BASE] = 0
    contours['lead'][:] = np.nan
    indices = [0, 2, 4, 6, 8, 10] if case == 'scattered' else range(6)
    for j, i in enumerate(indices):
        pitch = 70 if case == 'octave' else 67-j//2
        if case != 'missing f0':
            contours['lead'][i] = pitch
        for name in ('lead', 'vocals', 'original'):
            tracks[name][i, pitch-BASE] = 0 if name == 'original' and case == 'no original' else 10
        if case == 'leak':
            tracks['backing'][i, pitch-BASE] = 10
    layers = decode(p, pair, tracks, contours, bends=set() if case == 'ordinary' else {'bend'})['phrases']
    if case == 'bend':
        assert len(layers) == 1
        n, = layers[0]['notes']
        assert (n['id'], n['midi'], n['pairedFrames']) == ('other', 58, 6)
        assert layers[0]['anchors'][0]['midi'] == 62
    else:
        assert layers == []


@pytest.mark.parametrize('issue', [None, 'harmonic', 'instrument', 'leak', 'absent', 'lead', 'separate',
                                   'different', 'edited', 'scattered', 'other f0', 'missing repeat'])
def test_weak_entrance_under_speech_needs_its_own_simultaneous_spectrum(issue):
    spoken = line('speech', 0, 1, 66, vocalDelivery='spoken')
    heads = [line('first', 0, .5, 61), line('next', .5, .5, 63 if issue == 'different' else 61)]
    p, pair, signals, contours = example([spoken], heads)
    first = slice(0, 7)
    contours['backing'][first] = np.nan
    for name in ('backing', 'vocals', 'original'):
        signals[name][first, 73-BASE] = 4
    if issue == 'harmonic':
        signals['vocals'][first, 73-BASE] = 0
    elif issue == 'instrument':
        signals['instrument'] = signals['backing'].copy()
    elif issue == 'leak':
        signals['lead'][first, 61-BASE] = 9
    elif issue == 'absent':
        signals['original'][first, 61-BASE] = 0
    elif issue == 'lead':
        contours['lead'][first] = np.nan
    elif issue == 'separate':
        heads[1]['sourceStartMs'] += 80
    elif issue == 'edited':
        spoken['origin'] = 'manual'
    elif issue == 'scattered':
        signals['backing'][[2, 5], 61-BASE] = 0
    elif issue == 'other f0':
        contours['backing'][first] = 58
    elif issue == 'missing repeat':
        contours['backing'][:] = np.nan
    result = decode(p, pair, signals, contours)
    heard = [n for layer in result['phrases'] if layer['branch'] == 'backing' for n in layer['notes']]
    if issue:
        assert 'first' not in [n['id'] for n in heard]
    else:
        assert [n['id'] for n in heard] == ['first', 'next']
        # [0, 250 ms) contains the centre at 240 ms. The next syllable
        # starts at 280 ms on this clock and must not inherit that frame.
        assert heard[0]['supportFrames'] == heard[0]['pairedFrames'] == 7
        assert heard[1]['supportFrames'] == heard[1]['pairedFrames'] == 6
        assert heard[0]['sourceEndMs'] == heard[1]['sourceStartMs']
        assert 'weak' not in result['withheld']


def test_adjacent_words_do_not_borrow_a_frame_from_the_previous_attack():
    from server.vocal_layers import _observe

    first, second = line('a', 0, .5, 60), line('b', .5, .5, 60)
    melody = [line('voice', 0, 1, 67)]
    _, _, tracks, contours = example(melody, [first, second])
    word, _ = _observe(first, 'backing', melody, tracks, contours, .15, 0, .5)
    assert word['pairedFrames'] == 7
    # The second word has only two independent frames. An earlier frame
    # cannot supply its third vote for recognising a second voice.
    contours['backing'][9:] = np.nan
    assert _observe(second, 'backing', melody, tracks, contours, .15, 0, .5) == (None, 'weak')


def test_spoken_timing_can_carry_a_sung_partner_without_turning_speech_into_pitch():
    spoken = line('a', 0, 1, 67, vocalDelivery='spoken')
    p, pair, signals, contours = example([spoken], [line('x', .25, .75, 62)])
    # Retained MIDI 67 is just an editing fallback for the spoken attack.
    contours['lead'][:] = np.nan
    phrase, = decode(p, pair, signals, contours)['phrases']
    assert phrase['kind'] == 'duet'
    assert phrase['anchors'][0]['vocalDelivery'] == 'spoken'
    assert phrase['notes'][0]['midi'] == 62
    pair['backing'][0]['vocalDelivery'] = 'spoken'
    assert decode(p, pair, signals, contours)['phrases'] == []


def shared_take(tmp_path, main=67, pad=55, issue=None):
    """The separator sent both singers to one side. The other side has no pitch."""
    import soundfile as sf
    from server.storage import atomic_json
    from server.vocal_registers import VERSION

    rate = 16000
    t = np.arange(4*rate)/rate

    def vowel(pitch, start, end, speed, gains):
        gate = np.clip(25*np.minimum(t-start, end-t), 0, 1)
        hz = 440*2**((pitch-69)/12)*(1+.011*np.cos(2*np.pi*speed*t))
        phase = 2*np.pi*np.cumsum(hz)/rate
        return gate*sum(g*np.sin(i*phase) for i, g in enumerate(gains, 1))

    onset = .43 if issue == 'joint' else .77
    left = vowel(main, onset, 3.24, 4.25, [.18, .08, .075, .035, .02])
    if issue == 'bright':
        left = vowel(pad, .77, 3.24, 4.25, [.045, .20, .04, .12, .022, .048])
    if issue == 'breath':
        left[(t > 1.95) & (t < 2.35)] = 0
    right = vowel(pad, .43 if issue == 'joint' else .5, 3.5, 5.8, [.11, .037, .068, .015, .012, .01])
    if issue in ('release', 'rest', 'bright low', 'filtered low', 'detuned low', 'spill at release'):
        # A held, tuned centre outlasts a wide ensemble layer. Several
        # singers reinforce the low line during the attack.
        def tuned(pitch, stop, gains):
            gate = np.clip(25*np.minimum(t-.64, stop-t), 0, 1)
            phase = 2*np.pi*440*2**((pitch-69)/12)*t
            return gate*sum(g*np.sin(i*phase) for i, g in enumerate(gains, 1))

        right = tuned(pad, 2.45, [.10, .029, .066, .018])
        left = tuned(main+.22, 3.42, [.16, .13, .055])
        if issue == 'bright low':
            left = tuned(pad+.22, 3.42, [.05, .16, .044, .13, .014, .055])
        if issue in ('filtered low', 'detuned low'):
            shift = .4 if issue == 'detuned low' else .22
            left = tuned(pad+shift, 3.42, [.008, .16, .009, .13, .005, .055])
        left += tuned(pad, 1.74, [.022, .085, .019, .065])
        if issue == 'rest':
            left[(t > 2.36) & (t < 2.8)] = 0
    a = np.stack([left, .94*left], axis=1)
    b = np.stack([right, -.42*right], axis=1)
    for name, signal in [('analysis', b if issue == 'no mix' else a+b), ('stem-vocals', a+b),
                         ('stem-backing', b if issue == 'one' else a+b)]:
        sf.write(tmp_path/(name+'.wav'), signal, rate)
    lead = line('m', 1, 6, pad)
    if issue == 'manual':
        lead['origin'] = 'manual'
    if issue == 'spoken':
        lead['vocalDelivery'] = 'spoken'
    p, pair, signals, contours = example([lead], [line('g', 1, 6, pad)])
    contours['lead'][:] = np.nan
    if issue == 'missing':
        contours['backing'][:] = np.nan
    for key in ('backing', 'original', 'vocals'):
        signals[key][:, main-BASE] = 9
    if issue == 'guitar':
        signals['instrument'] = 10*signals['vocals']
    if issue == 'spill at release':
        signals['instrument'] = np.zeros_like(signals['vocals'])
        signals['instrument'][round(FPS*2.48):, main-BASE] = 100
    clock = dict(noteId='m', sourceStartSeconds=.5, sourceEndSeconds=3.5, fallback=issue == 'clock')
    (tmp_path/'game').mkdir()
    atomic_json(tmp_path/'game/score-evidence.json', dict(details={'timing': [clock]}))
    before = deepcopy(p)
    data = decode(p, pair, signals, contours, directory=tmp_path, registers=dict(version=VERSION, pairs=[]))
    assert p == before
    return [x for x in data['phrases'] if x['branch'] == 'stereo']


@pytest.mark.parametrize('main,pad', [(67, 55), (50, 62), (74, 62)])
def test_measured_same_stem_keeps_its_direction_and_actual_edges(tmp_path, main, pad):
    layer, = shared_take(tmp_path, main, pad)
    note, = layer['notes']
    assert note['midi'] == layer['register']['main'] == main
    assert layer['anchors'][0]['midi'] == layer['backingAnchors'][0]['midi'] == pad
    assert layer['register']['sharedFrames'] >= 17 and 'contourFrames' not in layer['register']
    assert .68 <= note['start']/2 <= .94 and 3.00 <= (note['start']+note['duration'])/2 <= 3.32


@pytest.mark.parametrize('main,pad', [(67, 55), (74, 62)])
def test_a_verified_joint_entrance_between_fft_frames_stays_on_the_guide(tmp_path, main, pad):
    # A .5 s guide begins halfway between the .48 s and .52 s FFT centres.
    # Both tones are already audible at that position. Waiting for the next
    # sixteenth would give the two singers different attacks.
    layer, = shared_take(tmp_path, main, pad, 'joint')
    n, = layer['notes']
    assert n['sourceStartMs'] == 500
    assert n['start'] == layer['anchors'][0]['start'] == layer['backingAnchors'][0]['start']
    assert n['midi'] == main


@pytest.mark.parametrize('issue', ['one', 'no mix', 'bright', 'manual', 'spoken', 'clock', 'missing', 'guitar',
                                   'bright low', 'filtered low'])
def test_no_shared_line_from_a_subharmonic_spill_or_stale_guide(tmp_path, issue):
    assert shared_take(tmp_path, issue=issue) == []


def test_two_halves_of_a_shared_guide_cannot_bridge_a_breath(tmp_path):
    layers = shared_take(tmp_path, issue='breath')
    layer, = layers
    n, = layer['notes']
    assert n['sourceEndMs'] <= 2080 or n['sourceStartMs'] >= 2220


@pytest.mark.parametrize('pitch', [60, 66, 71])
def test_upper_series_can_ring_out_after_the_low_section_releases(tmp_path, pitch):
    layer, = shared_take(tmp_path, pitch, pitch-12, 'release')
    n, = layer['notes']
    assert n['midi'] == pitch
    assert 3300 <= n['sourceEndMs'] <= 3500
    assert n['supportFrames'] <= 50  # The release is not a vote for two singers.


@pytest.mark.parametrize('pitch', [55, 62, 65, 68])
def test_bright_unison_does_not_become_a_duet_when_its_third_partial_drifts(tmp_path, pitch):
    assert shared_take(tmp_path, pitch+12, pitch, 'detuned low') == []


@pytest.mark.parametrize('issue', ['rest', 'spill at release'])
def test_independent_release_stops_before_a_breath_or_instrument_spill(tmp_path, issue):
    layer, = shared_take(tmp_path, main=66, pad=54, issue=issue)
    n, = layer['notes']
    assert n['sourceEndMs'] <= 2500


@pytest.mark.parametrize('damage', ['absent', 'invalid wav', 'invalid timing', 'cancel'])
def test_optional_shared_scan_cannot_discard_a_separate_duet(tmp_path, damage):
    from server import storage, vocal_registers
    p, pair, signals, contours = example(
        [line('m', 0, 1, 60), line('n', 3, 4, 57)],
        [line('duet', .25, .75, 67), line('guide', 3, 4, 57)])
    clock = tmp_path/'game/score-evidence.json'
    clock.parent.mkdir()
    storage.atomic_json(clock, {} if damage == 'invalid timing' else {
        'details': {'timing': [dict(noteId='n', fallback=False, sourceStartSeconds=1.5, sourceEndSeconds=3.5)]}})
    if damage == 'invalid wav':
        (tmp_path/'stem-vocals.wav').write_bytes(b'truncated')
    registers = dict(version=vocal_registers.VERSION, pairs=[])
    before = decode(p, pair, signals, contours, registers=registers)
    assert before['phrases'][0]['notes'][0]['id'] == 'duet'
    if damage == 'cancel':
        from unittest.mock import patch
        with patch('server.vocal_blend.measure', side_effect=storage.Cancelled), pytest.raises(storage.Cancelled):
            decode(p, pair, signals, contours, registers=registers, directory=tmp_path)
        return
    after = decode(p, pair, signals, contours, registers=registers, directory=tmp_path)
    assert after['phrases'] == before['phrases']
    assert after['withheld']['shared-unavailable'] == 1


@pytest.mark.parametrize('missing', [None, 'partner', 'lead', 'recording', 'guide', 'unrelated'])
def test_measured_shared_consonant_can_precede_the_first_clear_stereo_frame(missing):
    from server.vocal_registers import reconcile
    main, pad = line('hook', 0, 4, 72), line('pad', 0, 6, 60)
    p, pair, tracks, contours = example([main], [pad], frames=240)
    region = dict(start=.35, end=1.96, main=72, support=60, pairedFrames=27, supportFrames=30,
                  centre=list(range(48)), distinctFrames=12)
    _, report = reconcile([main], [dict(noteId='hook', sourceStartSeconds=0, sourceEndSeconds=2)],
                          dict(bpm=120, offsetSeconds=0), [region], [pad])
    if missing == 'lead':
        tracks['vocals'][:8, 72-BASE] = 0
    if missing == 'recording':
        tracks['original'][:7, 60-BASE] = 0
    if missing == 'partner':
        contours['backing'][:8] = np.nan
    if missing == 'guide':
        pair['backing'][0]['sourceStartMs'] = 205
    onset = {'hook' if missing != 'unrelated' else 'another': .02}
    result = decode(p, pair, tracks, contours, registers=report, sustain_onsets=onset)
    layer, = result['phrases']
    note, = layer['notes']
    assert note['start'] == (0 if not missing else .75)
    assert note['start'] + note['duration'] == 4
    assert (note['pairedFrames'], layer['register']['distinctFrames']) == (27, 12)
    assert main['duration'] == 4 and pad['duration'] == 6


@pytest.mark.parametrize('issue', ['', 'moved', 'archived', 'empty'])
def test_pickup_over_a_held_vowel_uses_the_current_foreground_only(issue):
    from server.vocal_registers import VERSION as register_version

    held = line('held', 0, 3, 70)
    project, pair, tracks, contours = example([held], [])
    layer = dict(id='pick', start=2, duration=.5, midi=61, supportFrames=6, pairedFrames=5,
                 sourceStartMs=1000, sourceEndMs=1250)
    take = dict(held=deepcopy(held), notes=[layer] if issue != 'empty' else [])
    if issue == 'moved':
        take['held']['duration'] += .25
    result = decode(project, pair, tracks, contours,
                    registers=dict(version=register_version if issue != 'archived' else "unknown", pairs=[], pickups=[take]))
    if issue:
        assert not result['phrases']
    else:
        added, = result['phrases']
        assert added['kind'] == 'duet' and added['notes'] == [layer]
