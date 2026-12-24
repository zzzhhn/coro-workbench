"""Two occurrences. Only the second entry survives in the foreground stem."""
from copy import deepcopy

import numpy as np
import pytest

from server.refrain import reconcile_refrain


def fixture(beat=.5, key=0):
    time = np.arange(9000) * .01
    vocal, lead, recording, pitch = [np.zeros_like(time) for _ in range(4)]
    mixed, chosen, solo = ([], []), ([], []), ([], [])
    backing = []

    def add(line, name, at, midi):
        name += str(len(line[0]))
        line[0].append(dict(id=name, start=at, duration=.5, midi=midi, origin='transcribed'))
        line[1].append(dict(noteId=name, sourceIds=[name], sourceStartSeconds=at*beat,
                            sourceEndSeconds=(at+.5)*beat, fallback=False))

    for verse in [0, 1]:
        for i, midi in enumerate([60, 62, 65, 60, 62, 62, 60, 60]*6):
            at = 4 + verse*40 + i*.5
            p = midi+key
            mask = (time >= at*beat) & (time < (at+.5)*beat)
            first = i < 8 or (verse and i < 16)
            vocal[mask], recording[mask], lead[mask] = .1, .18, .095 if first else .02
            pitch[mask] = 440 * 2**((p-69)/12)
            add(mixed, 'mix', at, p)
            add(solo, 'lead', at, p if first else 72+key)
            add(chosen, 'lead', at, p if first else 72+key)
            if i >= 8:
                backing.append(dict(start=at*beat, end=(at+.5)*beat, midi=p))
    return [mixed, chosen, solo, backing, dict(time=time, f0=pitch, activation=(pitch>0)*1.),
            lead, vocal, recording, beat]


@pytest.mark.parametrize('beat,transpose', [(.4, 5), (.5, 0), (.68, -7)])
def test_recover_the_sung_line_even_if_a_quieter_harmony_already_occupies_its_time(beat, transpose):
    args = fixture(beat, transpose)
    before = deepcopy(args[:3])
    notes, timing, changes = reconcile_refrain(*args)
    assert changes and args[:3] == before
    assert [(n['midi'], n['start'], n['duration']) for n in notes] == [
        (n['midi'], n['start'], n['duration']) for n in args[0][0]]
    assert [n['id'] for n in notes] == [r['noteId'] for r in timing]
    assert notes[:8] == before[1][0][:8]
    assert all(event['sourceIds'] for row in changes for event in row['events'])


@pytest.mark.parametrize('condition', ['no-switch', 'similar-level', 'no-vocal', 'weak-vocal', 'no-pitch',
                                       'missing-attacks', 'spoken', 'manual', 'overlap', 'not-repeated'])
def test_do_not_transfer_a_repeated_backing_line_or_lose_edits(condition):
    args = fixture()
    mix, chosen, solo, backing, contour, lead, vocal, recording, beat = args
    if condition == 'no-switch':
        for n in solo[0][56:64]:
            n['midi'] = 72
    if condition == 'similar-level':
        lead[:] = vocal * .85
    if condition == 'no-vocal':
        vocal[:] = 0
    if condition == 'weak-vocal':
        recording[:] *= 10
    if condition == 'no-pitch':
        contour['activation'][:] = 0
    if condition == 'missing-attacks':
        backing.clear()
    if condition == 'spoken':
        for n in mix[0][8:16]:
            n['vocalDelivery'] = 'spoken'
    if condition == 'manual':
        chosen[0][12]['origin'] = 'manual'
    if condition == 'overlap':
        chosen[0][7]['duration'] += .25
    if condition == 'not-repeated':
        for n in mix[0][48:]:
            n['midi'] += 1
    notes, timing, changes = reconcile_refrain(*args)
    assert not changes
    assert (notes, timing) == chosen


def test_splice_does_not_undo_a_previous_recovery_or_break_a_slur():
    args = fixture()
    chosen = args[1]
    # Protect a recovered note in one passage and the slur target in the other.
    chosen[0][62]['slurTo'] = chosen[0][64]['id']
    assert reconcile_refrain(*args, protected={'lead20'}) == (*chosen, [])


def test_mixed_clock_cannot_erase_a_response_between_phrases():
    args = fixture()
    for part in args[0]:
        del part[18:21]
    notes, _, _ = reconcile_refrain(*args)
    assert set(n['id'] for n in args[1][0][:48]) <= {n['id'] for n in notes}


def test_double_attested_ending_is_not_determined_by_id_prefix():
    from server.refrain import _keep_articulation, _rows
    mixed, selected, isolated = fixture()[:3]
    line = _rows(mixed)[:1]
    old = _rows(selected)[:1]
    old[0]['start'] += .12
    old[0]['note']['id'] = 'lead-any'
    other = [dict(start=old[0]['start'], midi=60)]
    assert _keep_articulation(old, line, other, _rows(isolated)) == line
    assert _keep_articulation(old, line, [], old) == line
    assert _keep_articulation(old, line, other, old) == old


def test_restore_merges_receipts_and_validates_with_the_downstream_ownership_gate(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from server import vocal_focus, lead_phrase_review, lead_ownership
    mixed, selected, isolated, backing, contour, lead, vocal, recording, beat = fixture()
    monkeypatch.setattr(lead_phrase_review, '_envelope', lambda p: (
        vocal if p.name == 'stem-vocals.wav' else recording, .01))
    monkeypatch.setattr(vocal_focus, 'read_json', lambda p: {'events': backing})
    report = dict(withheld=[], replaced=['mix8'], foregroundUsed=96)
    analysis = dict(quality={}, transforms=[])
    status = SimpleNamespace(check_cancelled=lambda: None)
    args = (tmp_path, status, [4, 4], mixed, selected, isolated, report, analysis, contour, lead, beat)
    notes, timing = vocal_focus._restore_line(*args)
    assert report['replaced'] == [] and report['refrainSwitches']
    quality = analysis['quality']
    assert quality['leadAddedNotes'] == quality['leadRemovedNotes'] == 72
    assert len(notes) == len(timing) == 96
    evidence = dict(timing=timing, phraseRecovery=report['phraseRecovery'])
    project = dict(source=dict(analysis=analysis))
    assert len(lead_ownership._recovered(project, dict(notes=notes), evidence)) == 72
    notes[12]['midi'] += 1
    assert not lead_ownership._recovered(project, dict(notes=notes), evidence)


def test_dense_handoff_only_in_explicit_trial_and_never_through_a_hold():
    from scripts.rehearse_repeated_line import proposal
    from server.refrain import _blocks, _rows
    args = fixture()
    mixed, chosen, solo, backing, contour, lead, vocal, recording, beat = args
    # Follow the original two statements with a separate dense single-pitch
    # run and then two bars of independently heard foreground.
    for bar in range(18, 24):
        for tick in range(8):
            at = bar*4 + tick*.5
            for part, prefix, pitch in ((mixed, 'm', 64), (chosen, 'l', 67),
                                        (solo, 'l', 64 if bar >= 22 else 67)):
                name = prefix + str(len(part[0]))
                part[0].append(dict(id=name, start=at, duration=.5, midi=pitch, origin='transcribed'))
                part[1].append(dict(noteId=name, sourceIds=[name], sourceStartSeconds=at*beat,
                                    sourceEndSeconds=(at+.5)*beat, fallback=False))
            mask = (contour['time'] >= at*beat) & (contour['time'] < (at+.5)*beat)
            lead[mask], vocal[mask], recording[mask] = .09 if bar >= 22 else .01, .1, .16
            contour['activation'][mask] = 1
            contour['f0'][mask] = 440 * 2**((64-69)/12)
            backing.append(dict(start=at*beat, end=(at+.5)*beat, midi=64))
    blocks = _blocks(_rows(mixed), _rows(solo), backing, contour, lead, vocal, recording, beat)
    before = _rows(chosen)
    assert reconcile_refrain(*args)[0][-48:] == chosen[0][-48:]
    notes, receipt = proposal(blocks, before, set())
    assert notes[-48:-16] == mixed[0][-48:-16]
    assert notes[:-48] == chosen[0][:-48] and notes[-16:] == chosen[0][-16:]
    assert receipt['witnessSeconds'] == 44
    assert proposal(blocks, before, {chosen[0][-45]['id']}) is None
    assert proposal(blocks, before, set(), [dict(startBeat=75, endBeat=76)]) is None
    assert proposal({k: v for k, v in blocks.items() if k >= 18}, before, set()) is None
    blocks[22]['fg'].clear()
    assert proposal(blocks, before, set()) is None


@pytest.mark.parametrize('case', ['protected', 'reordered', 'manual', 'transpose', 'confirmed', 'rejected'])
def test_trial_refuses_protected_or_mismatched_drafts_before_opening_audio(case, tmp_path):
    from scripts.rehearse_repeated_line import detect
    meta = dict(revision=1, measureMap=[1, 2], options={})
    analysis = {}
    source = dict(source=dict(analysis=analysis), timeSignature=[4, 4], tempo=90, measures=2)
    draft = dict(source, arrangement=meta, parts=[dict(notes=[])])
    if case == 'protected':
        meta['locks'] = [dict(start=1, end=2)]
    if case == 'reordered':
        meta['measureMap'].reverse()
    if case == 'manual':
        draft['parts'][0]['notes'].append(dict(origin='manual'))
    if case == 'transpose':
        meta['options']['transpose'] = 12
    if case == 'confirmed':
        analysis['confirmedBranchPhrases'] = ['saved']
    if case == 'rejected':
        analysis['leadOwnership'] = dict(intervals=[dict(reason='listener-rejected')])
    assert detect(tmp_path, source, draft) is None
