"""Synthetic vocal parts only. The second statement falls out of the lead stem."""
from copy import deepcopy

import numpy as np
import pytest

from server.lead_recovery import recover_phrases


def fixture(transpose=0, offset=0, echo=None):
    melody = [60, 62, 62, 65, 64, 62, 60, 62, 64, 67, 65, 64]
    echo = melody if echo is None else echo
    notes, timing = [], []
    t = np.arange(2400) / 100
    lead, vocal, mix, f0 = [np.zeros_like(t) for _ in range(4)]
    for k, line in enumerate([melody, echo, melody]):
        for j, key in enumerate(line):
            a = 1 + k * 6.5 + j / 2 + offset
            b = a + (.26 if j == 5 else .5)
            p = key + transpose
            mask = (t >= a) & (t < b)
            vocal[mask], mix[mask] = .1, .25
            f0[mask] = 440 * 2 ** ((p-69)/12)
            if k != 1:
                lead[mask] = .1
            key = f'game-{len(notes)}'
            notes.append(dict(id=key, start=2*a, duration=2*(b-a), midi=p, origin='transcribed', velocity=.7))
            timing.append(dict(noteId=key, sourceIds=[key], sourceStartSeconds=a, sourceEndSeconds=b, fallback=False))
    kept = list(range(12)) + list(range(12+len(echo), len(notes)))
    before = ([notes[i] for i in kept], [timing[i] for i in kept])
    absent = {n['id'] for n in notes[12:-12]}
    contour = dict(time=t, f0=f0, activation=(f0>0).astype(float))
    return [(notes, timing), before, absent, contour, lead, vocal, mix, .5]


@pytest.mark.parametrize('shift,offset', [(0, 0.), (-8, .35), (7, 1.2)])
def test_repeated_sung_phrase_only_rejoins_in_the_gap(shift, offset):
    args = fixture(shift, offset)
    original = deepcopy(args[:3])
    notes, timing, receipt = recover_phrases(*args)
    assert (notes, timing) == args[0]
    assert args[:3] == original
    assert {x['noteId'] for x in receipt['events']} == args[2]
    assert notes[13]['midi'] == notes[14]['midi']
    assert notes[17]['duration'] < 1


def test_contour_only_spoken_count_in_does_not_disable_a_later_phrase():
    args = fixture()
    for line in args[:2]:
        line[0][0]['vocalDelivery'] = 'spoken'
        line[1][0]['sourceIds'] = []
    notes, clock, report = recover_phrases(*args)
    assert (notes, clock) == args[0]
    assert {x['noteId'] for x in report['events']} == args[2]
    assert all(x['sourceIds'] for x in report['events'])
    # Missing evidence for an ordinary sung attack must still fail closed.
    args[0][1][14]['sourceIds'] = []
    assert not recover_phrases(*args)[2]['events']


@pytest.mark.parametrize('problem', ['echo', 'harmony', 'quiet', 'leak', 'unvoiced', 'missing', 'detached', 'spoken', 'manual'])
def test_no_automatic_promotion_from_a_separate_part(problem):
    echo = {'echo': [60,62,62], 'harmony': [65,67,67,70,69,67,65,67,69,72,70,69]}.get(problem)
    args = fixture(echo=echo)
    mask = (args[3]['time'] >= 7.5) & (args[3]['time'] < 13.5)
    if problem == 'quiet':
        args[5][mask] *= .08
    if problem == 'leak':
        args[6][mask] *= 8
    if problem == 'unvoiced':
        args[3]['activation'][mask] = .1
    if problem == 'missing':
        args[3] = None
    if problem == 'detached':
        args[4][:] = 0
    if problem == 'spoken':
        for n in args[0][0][12:-12]:
            n['vocalDelivery'] = 'spoken'
    if problem == 'manual':
        args[0][0][13]['origin'] = 'manual'
    notes, timing, audit = recover_phrases(*args)
    assert (notes, timing) == args[1]
    assert not audit['events']


def test_occupied_audio_or_printed_time_is_never_replaced():
    for k in (0, 1):
        args = fixture()
        notes, clock = args[1]
        if k:
            notes[11]['duration'] += 2
        else:
            clock[11]['sourceEndSeconds'] += 1
        after, after_clock, audit = recover_phrases(*args)
        assert all(n in after for n in notes)
        assert all(r in after_clock for r in clock)
        assert not any(r['noteId'] == 'game-12' for r in audit['events'])


@pytest.mark.parametrize('shift', [-7, 0, 5])
def test_a_response_cannot_be_its_own_proof_of_a_solo_reprise(shift):
    # In register, on beat, as prominent as the lead, but this repeated call
    # occurs only during a single break. Neither statement has a solo anchor.
    args = fixture(transpose=shift, echo=[60, 64, 62, 65, 67, 62] * 2)
    notes, timing, audit = recover_phrases(*args)
    assert (notes, timing) == args[1]
    assert not audit['events']


def test_independent_answers_in_two_rests_are_not_solo_anchors():
    args = fixture(echo=[60, 64, 62, 65, 67, 62, 60, 64, 62, 65])
    # The same reply occurs across a breath, but only in the withheld path.
    for idx in (16, 17):
        args[2].remove(args[0][0][idx]['id'])
    assert not recover_phrases(*args)[2]['events']


def test_a_later_restatement_can_confirm_a_phrase_after_an_unverified_repeat():
    args = fixture()
    for line in args[1]:
        del line[:12]
    notes, timing, receipt = recover_phrases(*args)
    assert len(receipt['events']) == 12
    assert receipt['phrases'][0]['foregroundMotifs'] > 0
    assert (notes, timing) == (args[0][0][12:], args[0][1][12:])


def test_different_foreground_ids_work_but_a_single_matching_onset_is_not_proof():
    args = fixture()
    notes, clocks = deepcopy(args[1])
    args[1] = (notes, clocks)
    for i, (note, clock) in enumerate(zip(notes, clocks)):
        note['id'] = clock['noteId'] = f'isolated-{i}'
        clock['sourceIds'] = [note['id']]
        clock['sourceStartSeconds'] += .02
    assert len(recover_phrases(*args)[2]['events']) == 12
    for i, clock in enumerate(clocks):
        if i % 4:
            clock['sourceStartSeconds'] += .08
    assert not recover_phrases(*args)[2]['events']


def test_an_unrepeated_phrase_can_still_rejoin_between_two_continuous_ends():
    args = fixture(echo=[60, 64, 62, 65, 67, 62, 60, 64, 62, 65, 62, 60])
    for idx in (12, 23):
        where = 12 if idx == 12 else 13
        for selected, complete in zip(args[1], args[0]):
            selected.insert(where, complete[idx])
        args[2].remove(args[0][0][idx]['id'])
    notes, timing, receipt = recover_phrases(*args)
    assert (notes, timing) == args[0]
    assert receipt['phrases'][0]['connected']
    assert not receipt['phrases'][0]['foregroundMotifs']


def test_independently_verified_register_does_not_void_an_entire_recovery():
    from server import vocal_registers
    from server.lead_ownership import _recovered

    notes, clock, receipt = recover_phrases(*fixture())
    part = {'notes': notes}
    quality = dict(leadRecoveryVersion=receipt['version'], leadRecoveredNotes=len(receipt['events']))
    project = dict(source=dict(analysis=dict(quality=quality)))
    before = deepcopy(receipt)
    original = receipt['events'][0]
    target = next(n for n in notes if n['id'] == original['noteId'])
    expected = {n['noteId'] for n in receipt['events']}
    report = dict(phraseRecovery=receipt)
    evidence = dict(phraseRecovery=receipt, timing=clock)
    assert _recovered(project, part, evidence) == expected
    target['midi'] += 12
    assert not _recovered(project, part, evidence)
    change = dict(noteId=target['id'], before=original['midi'], after=target['midi'])
    vocal_registers.record(report, dict(changes=[change]))
    evidence['phraseRecovery'] = report['phraseRecovery']
    assert _recovered(project, part, evidence) == expected
    assert receipt == before  # earlier passage evidence is immutable
    assert report['phraseRecovery']['events'][0]['beforeRegisterMidi'] == original['midi']
    assert report['phraseRecovery']['events'][1:] == receipt['events'][1:]
    target['midi'] -= 12
    assert not _recovered(project, part, evidence)
    target['midi'] += 12
    target['start'] += .25
    assert not _recovered(project, part, evidence)


def test_only_matching_recovered_notes_can_cross_the_automatic_ownership_gate():
    from server.lead_ownership import _listener_intervals, detect_ownership
    args = fixture()
    notes, clock, receipt = recover_phrases(*args)
    part = {'id': 'game-vocals', 'role': 'lead', 'notes': notes}
    manual = [dict(reason=r, noteIds=['game-13']) for r in ('listener-track-held', 'listener-rejected',
                                                          'reanalysis-changed', 'separator-disagreement')]
    quality = dict(leadRecoveryVersion=receipt['version'], leadRecoveredNotes=len(receipt['events']))
    project = dict(parts=[part], source=dict(analysis=dict(quality=quality, leadOwnership=dict(
        version='lead-ownership-1', partId='game-vocals', intervals=manual))))
    evidence = dict(timing=clock, envelopes=dict(lead=args[4], backing=args[5]-args[4], hop=.01),
                    backingContour=args[3], phraseRecovery=receipt)
    check = lambda: detect_ownership(project, evidence, lambda role, *_: dict(state='yes' if role == 'backing' else 'no'))
    assert _listener_intervals(project) == manual
    ownership, diagnostics = check()
    assert not ownership
    assert diagnostics['coverage']['recoveredNotes'] == 12
    for obj, key in [(notes[13], 'start'), (notes[13], 'midi'), (clock[13], 'sourceStartSeconds')]:
        obj[key] += .01
        ownership, diagnostics = check()
        assert 'game-13' in ownership['intervals'][0]['noteIds']
        assert not diagnostics['coverage']['recoveredNotes']
        obj[key] -= .01
    del evidence['phraseRecovery']
    assert check()[0]['intervals']


def test_missing_or_invalid_clock_never_manufactures_a_phrase():
    for scenario in ('fallback', 'duplicate', 'unanchored', 'nan', 'short recording', 'orphan tie'):
        args = fixture()
        mixed, clock = args[0]
        if scenario == 'fallback':
            clock[15]['fallback'] = True
        elif scenario == 'duplicate':
            clock[15]['noteId'] = clock[16]['noteId']
        elif scenario == 'unanchored':
            clock[15]['sourceIds'] = []
        elif scenario == 'nan':
            args[5][3] = np.nan
        elif scenario == 'short recording':
            args[6] = args[6][:400]
        else:
            mixed[15]['tieTo'] = 'other-song-15'
        notes, timing, audit = recover_phrases(*args)
        assert (notes, timing) == args[1]
        assert not audit['events']


@pytest.mark.parametrize('scenario', ['return', 'mono', 'only-one', 'no-foreground', 'low-level', 'off-register', 'unpitched'])
def test_stereo_phrase_requires_periodicity_a_second_statement_and_a_known_entrance(tmp_path, scenario):
    import soundfile as sf
    from server.lead_recovery import _rows
    from server.stereo_vocal import stereo_returns
    sample_rate = 12000
    path = tmp_path / 'singing.wav'
    time = np.arange(sample_rate * 18) / sample_rate
    side = np.zeros(len(time))
    mono = np.zeros_like(side)
    notes, clock = [], []
    for phrase in range(2):
        for j, midi in enumerate([60, 62, 60, 64, 65, 64]):
            start = 1 + phrase * 8 + j / 2
            mask = (time >= start) & (time < start+.5)
            tone = np.sin(time[mask] * 2 * np.pi * 440 * 2 ** ((midi-69)/12))
            mono[mask] = .12 * tone
            if not (scenario == 'only-one' and phrase):
                side[mask] = .24 * tone
            i = f'game-{len(notes)}'
            notes.append(dict(id=i, midi=midi, start=start*2, duration=1, origin='transcribed'))
            clock.append(dict(noteId=i, sourceIds=[i], sourceStartSeconds=start,
                              sourceEndSeconds=start+.5, fallback=False))
    if scenario == 'unpitched':
        side = np.random.default_rng(1).normal(0, .21, len(side))
    elif scenario == 'low-level':
        side *= .01
    sf.write(path, mono if scenario == 'mono' else np.stack([mono+side, mono-side], axis=1), sample_rate)
    anchors = set() if scenario == 'no-foreground' else {'game-0'}
    low = 72 if scenario == 'off-register' else 56
    results = stereo_returns(path, _rows((notes,clock)), anchors, set(range(6,12)),
                             np.ones(1800)*.25, .1, low, low+12, .5, lambda: None)
    if scenario == 'return':
        assert len(results) == 1
        assert [r['note'] for r in results[0][0]] == notes[6:]
    else:
        assert not results


def joined_gap():
    args = fixture(echo=[60, 61, 63, 65, 62, 61] * 2)
    # One continuous line through both joins, without a rest in the middle.
    notes, times = args[0]
    notes[17]['duration'] = 1.
    times[17]['sourceEndSeconds'] = times[18]['sourceStartSeconds']
    for index in (12, 23):
        at = 12 if index == 12 else 13
        args[1][0].insert(at, notes[index])
        args[1][1].insert(at, times[index])
        args[2].remove(notes[index]['id'])
    return args


@pytest.mark.parametrize('problem', ['none', 'real-rest', 'spoken', 'pitch-conflict', 'weak', 'occupied'])
def test_an_overlapping_printed_pickup_is_evidence_only(problem):
    args = joined_gap()
    notes, times = args[0]
    # Only the foreground decision changed this duration. Its audio ends
    # exactly at the onset of the withheld neighbour tone.
    args[1][0][12] = {**notes[12], 'duration': 1.125}
    if problem == 'real-rest':
        times[13]['sourceStartSeconds'] += .15
    elif problem == 'spoken':
        notes[13]['vocalDelivery'] = 'spoken'
    elif problem == 'pitch-conflict':
        notes[13]['midi'] += 8
    elif problem == 'weak':
        args[5][800:1300] *= .1
    elif problem == 'occupied':
        args[1][0][12]['duration'] = 2.125
    before = deepcopy(args[1])
    result, clock, report = recover_phrases(*args)
    assert args[1] == before
    if problem == 'none':
        assert report['phrases'][0]['method'] == 'blocked-attack'
        assert [n['id'] for n in result] == [n['id'] for n in notes if n is not notes[13]]
        assert clock == times[:13] + times[14:]
    else:
        assert (result, clock) == before


def test_only_the_well_supported_beginning_of_a_joined_gap_can_return():
    args = joined_gap()
    notes, timing = args[0]
    # Keep an uninterrupted three-attack beginning. The remainder has no
    # reliable pitch. Neither shortening the tail nor filling it is justified.
    timing[15]['sourceEndSeconds'] = timing[16]['sourceStartSeconds']
    args[3]['activation'][950:1300] = 0.
    result, _, report = recover_phrases(*args)
    assert report['phrases'][0]['method'] == 'supported-prefix'
    assert result == notes[:16] + notes[23:]
    args[3]['activation'][900:950] = 0.
    assert not recover_phrases(*args)[2]['events']
