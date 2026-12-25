"""A pitched solo vowel passes into a harmonised refrain on both returns."""
from copy import deepcopy

import numpy as np
import pytest

from server.refrain import reconcile_refrain


def voices(beat=.54, shift=0, variant=''):
    t = np.arange(0, 52, .01)
    full, lead, recording, f0, isolated, backing_f0 = [np.zeros_like(t) for _ in range(6)]
    mixed, selected, solo = ([], []), ([], []), ([], [])
    harmony = []

    def write(line, key, at, length, midi):
        n = dict(id=key, start=at, duration=length, midi=midi, origin='transcribed', velocity=.7)
        line[0].append(n)
        line[1].append(dict(noteId=key, sourceIds=[key], sourceStartSeconds=at*beat,
                            sourceEndSeconds=(at+length)*beat, fallback=False))

    for repeat in (0, 1):
        melody = [62, 65, 67, 67, 67, 65, 64, 62, 62, 65, 64, 62, 60, 62, 65, 67, 67, 64]
        # The second performance changes its penultimate note.
        if repeat:
            melody[-2] = 65
        for i, pitch in enumerate(melody):
            name = f'{repeat}-{i}'
            at = 4 + repeat*32 + (i*.5 if i < 3 else 4+(i-3)*.5)
            length = 3 if i == 2 else .5
            is_lead = i < 3 or i == 17
            if i == 2 and variant != 'different cue':
                pitch += 12
            if i == 2 and variant == 'different cue':
                pitch = 71
            if i == 2 and variant == 'rest':
                length = .5
            if repeat and not is_lead and variant == 'different phrase':
                pitch += 3
            pitch += shift
            mask = (at*beat <= t) & (t < (at+length)*beat)
            full[mask], recording[mask], lead[mask] = .1, .18, .09 if is_lead else .002
            f0[mask] = 440 * 2**((pitch-69)/12)
            write(mixed, name, at, length, pitch)
            if is_lead:
                write(selected, name, at, length, pitch)
                write(solo, 'iso-'+name, at, length, pitch)
                isolated[mask] = f0[mask]
            else:
                harmony.append(dict(start=at*beat, end=(at+length)*beat, midi=pitch))
                backing_f0[mask] = f0[mask]
                if variant == 'no mixed pitch':
                    f0[mask] = 0
                if variant == 'only backing':
                    full[mask] = .01
                if variant == 'talk':
                    mixed[0][-1]['vocalDelivery'] = 'spoken'
    if variant == 'edited':
        selected[0][0]['lyric'] = 'love'
    if variant == 'other time':
        for r in harmony:
            r['start'] += .2
    if variant == 'sustain':
        selected[0][2]['duration'] += 1
    if variant == 'guide only':
        backing_f0[:] = 0
    def contour(pitches):
        return dict(time=t, f0=pitches, activation=(pitches>0)*1.)
    return [mixed, selected, solo, harmony, contour(f0), lead, full, recording, beat], dict(
        isolated_contour=contour(isolated), backing_contour=contour(backing_f0))


@pytest.mark.parametrize('beat,shift', [(.43, -4), (.61, 1)])
def test_both_statements_move_to_the_other_stem_after_a_sung_cue(beat, shift):
    args, kw = voices(beat, shift)
    orig = deepcopy(args[:4])
    notes, clock, changes = reconcile_refrain(*args, **kw)
    assert (notes, clock) == args[0]
    assert changes and args[:4] == orig
    assert {e['noteId'] for piece in changes for e in piece['events']} == {
        n['id'] for n in notes if n not in orig[1][0]}
    assert notes[-2]['midi'] == 65 + shift


@pytest.mark.parametrize('case', ['different cue', 'rest', 'different phrase', 'no mixed pitch', 'only backing',
                                  'talk', 'edited', 'other time', 'guide only'])
def test_a_doubled_response_is_not_ground_truth(case):
    args, kw = voices(variant=case)
    assert reconcile_refrain(*args, **kw) == (*args[1], [])


def test_does_not_cut_a_held_phrase_or_relax_a_prior_decision():
    args, kw = voices(variant='sustain')
    notes, clock, _ = reconcile_refrain(*args, **kw)
    assert notes[:4] == args[1][0][:4]
    assert clock[:4] == args[1][1][:4]


def test_allow_an_overlapping_solo_fill_to_finish_before_rejoining_the_chorus():
    args, kw = voices()
    selected, clocks = args[1]
    selected[2]['duration'] -= .5
    clocks[2]['sourceEndSeconds'] = 7.5*args[-1]
    fill = dict(id='fill', start=7.5, duration=2, midi=74, origin='transcribed', velocity=.7)
    selected.insert(3, fill)
    clocks.insert(3, dict(noteId='fill', sourceStartSeconds=7.5*args[-1],
                          sourceEndSeconds=9.5*args[-1], sourceIds=['own'], fallback=False))
    notes, timing, pieces = reconcile_refrain(*args, **kw)
    assert notes[:4] == selected[:4] and timing[:4] == clocks[:4]
    assert notes[4:] == args[0][0][6:] and timing[4:] == args[0][1][6:]
    assert pieces[0]['startSeconds'] == clocks[3]['sourceEndSeconds']


def test_keep_a_short_solo_answer_in_a_real_hole_without_claiming_it_as_chorus():
    args, kw = voices()
    note, clock = [v.pop(8) for v in args[0]]
    note.update(id='solo-answer', midi=72)
    clock.update(noteId=note['id'], sourceIds=['isolated-attack'])
    args[1][0].insert(3, note)
    args[1][1].insert(3, clock)
    notes, clocks, pieces = reconcile_refrain(*args, **kw)
    assert notes[8] == note and clocks[8] == clock
    assert len(notes) == len(clocks) == 36
    assert all(e['noteId'] != note['id'] for p in pieces for e in p['events'])
    assert not any(p['displaced'] for p in pieces)


@pytest.mark.parametrize('case', ['silent solo', 'cut short', 'switched cue', 'late guide'])
def test_both_cues_and_complete_local_contours_are_required(case):
    args, kw = voices()
    if case == 'silent solo':
        kw['isolated_contour']['f0'][:] = 0
    if case == 'switched cue':
        kw['isolated_contour']['f0'][:1800] *= 1.27
    if case == 'cut short':
        kw['backing_contour'] = {k: v[:2450] for k, v in kw['backing_contour'].items()}
    if case == 'late guide':
        kw['backing_contour'] = {k: v[560:] for k, v in kw['backing_contour'].items()}
    assert reconcile_refrain(*args, **kw) == (*args[1], [])


def test_foreground_can_be_missing_without_any_other_replacement(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from server import vocal_focus, lead_phrase_review, lead_ownership

    args, kw = voices()
    mixed, selected, solo, backing, contour, lead, full, recording, beat = args
    monkeypatch.setattr(lead_phrase_review, '_envelope', lambda p: (
        full if p.name == 'stem-vocals.wav' else recording, .01))
    monkeypatch.setattr(vocal_focus, 'backing_contour', lambda p: kw['backing_contour'])
    monkeypatch.setattr(vocal_focus, 'read_json', lambda p: {'events': backing})
    held = [dict(noteId=n['id'], reason='foreground_absent') for n in mixed[0] if n not in selected[0]]
    report = dict(withheld=held, foregroundUsed=0, replaced=[])
    analysis = dict(quality={}, transforms=[])
    notes, timing = vocal_focus._restore_line(
        tmp_path, SimpleNamespace(check_cancelled=lambda: None), [4, 4], mixed, selected, solo, report,
        analysis, contour, lead, beat, isolated_contour=kw['isolated_contour'])
    assert (notes, timing) == mixed
    assert not report['withheld']
    evidence = dict(timing=timing, phraseRecovery=report['phraseRecovery'])
    assert lead_ownership._recovered(dict(source=dict(analysis=analysis)), dict(notes=notes), evidence) == {
        w['noteId'] for w in held}
