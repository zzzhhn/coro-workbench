"""No song data or checkpoints: two synthetic singers and a competing keyboard."""
import json
import runpy
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from server.vocal_register_review import branch_agreement, register_candidates
from server.separator_stems import KARA2_SHA256, file_sha256, stem_hashes


def make_take(tmp_path, *, rises=(True, True, False), midi=61, bpm=106,
              leak=False, gain=1., second=0, locked=False, sr=16000):
    q = 60 / bpm
    offset = .13
    time = np.arange(round((8 * len(rises) + 1) * q * sr)) / sr
    signal, keys = np.zeros_like(time), np.zeros_like(time)
    total, high = [], []
    for i, raised in enumerate(rises):
        pitch = midi + (second if i == 1 else 0)
        t = offset + (i * 8 + 4) * q
        phase = 2 * np.pi * time * (440 * 2 ** ((pitch - 69) / 12))
        single = .12 * (np.sin(phase) + .32 * np.sin(phase * 2) + .23 * np.sin(phase * 3)
                        + .15 * np.sin(phase * 4))
        # The second singer is slightly detuned and has an independent phase.
        # For a timbre-only change, even harmonics stay locked to the low source.
        if not locked:
            phase = phase * 1.007 + .4
        double = .22 * (np.sin(phase * 2) + .63 * np.sin(phase * 4) + .31 * np.sin(phase * 6))
        before = (time >= t - 2.5 * q) & (time < t)
        after = (time >= t) & (time < t + 3 * q)
        signal[before] = single[before]
        signal[after] = gain * single[after]
        if raised:
            signal[after] += (.14 if leak else 1.) * double[after]
            if leak:
                keys[after] += double[after]
        for start, end in zip([-2.5, -1.5, -1., -.5, 0], [-1.5, -1., -.5, 0, 3.]):
            total.append({'start': t + start * q, 'end': t + end * q, 'midi': pitch})
        if i == 0:
            high.append({'start': t, 'end': t + 3 * q, 'midi': pitch + 12})
    mix, voice = tmp_path / 'mix.wav', tmp_path / 'stem.wav'
    sf.write(voice, signal, sr, subtype='FLOAT')
    sf.write(mix, signal + keys, sr, subtype='FLOAT')
    return total, [total, high], dict(vocal_path=voice, mixture_path=mix, bpm=bpm, offset_seconds=offset)


@pytest.mark.parametrize('midi,bpm', [(54, 84), (64, 128)])
def test_keeps_local_and_corroborated_repeats_but_checks_dry_ending(tmp_path, midi, bpm):
    notes, tracks, args = make_take(tmp_path, midi=midi, bpm=bpm)
    before = deepcopy((notes, tracks))
    rows = register_candidates(notes, tracks, **args)
    assert [(r['lowerMidi'], r['upperMidi'], r['support']) for r in rows] == [
        (midi, midi + 12, 'local'), (midi, midi + 12, 'repeat')]
    assert rows[0]['startSeconds'] == pytest.approx(.13 + 4 * 60 / bpm, abs=.00001)
    assert rows[0]['endSeconds'] == pytest.approx(.13 + 6 * 60 / bpm, abs=.00001)
    assert rows[0]['endSeconds'] < rows[0]['lowerRunEndSeconds']
    assert rows[1]['directRepeatSeconds'] == [rows[0]['startSeconds']]
    assert rows[1]['branchOctaveCoverage'] == 0
    assert not any(row['possibleContinuation'] for row in rows)
    assert register_candidates(notes, tracks[::-1], **args) == rows
    assert (notes, tracks) == before


@pytest.mark.parametrize('settings', [
    {'rises': (True,)}, {'rises': (False, False), 'gain': 3},
    {'second': 5}, {'leak': True}, {'locked': True},
])
def test_no_register_transfer_on_single_appearance_gain_change_or_instrument(tmp_path, settings):
    notes, tracks, args = make_take(tmp_path, **settings)
    assert register_candidates(notes, tracks, **args) == []


def test_a_branch_thats_only_a_copy_cannot_vote_twice(tmp_path):
    notes, tracks, args = make_take(tmp_path)
    assert register_candidates(notes, [notes, notes], **args) == []
    tracks[-1][0]['end'] = tracks[-1][0]['start'] + .16
    assert register_candidates(notes, [tracks[-1] * 5], **args) == []
    assert not register_candidates(notes, [], **args)


def test_incompatible_recording_clocks_are_refused(tmp_path):
    notes, tracks, args = make_take(tmp_path)
    sf.write(args['mixture_path'], np.zeros(500), 16000)
    with pytest.raises(ValueError, match='clock'):
        register_candidates(notes, tracks, **args)


def test_an_octave_already_sounding_is_not_a_confirmed_attack(tmp_path):
    notes, tracks, args = make_take(tmp_path)
    tracks[-1][0]['start'] -= .65
    first, repeat = register_candidates(notes, tracks, **args)
    assert first['possibleContinuation']
    assert first['priorOctaveCoverage'] == 1
    assert not repeat['possibleContinuation']
    assert any(r['coverage'] == r['priorCoverage'] == 1 for r in first['branches'])


@pytest.mark.parametrize('key,value', [('midi', 60.9), ('end', float('nan')), ('start', True)])
def test_invalid_events_are_not_silently_rounded(tmp_path, key, value):
    notes, tracks, args = make_take(tmp_path)
    notes[0][key] = value
    with pytest.raises(ValueError, match='event times'):
        register_candidates(notes, tracks, **args)


def test_bar_agreement_tracks_alternating_branches_without_assuming_a_singer():
    # Negative pickup clock in 6/8. An attack belongs to its starting bar.
    args = dict(bpm=120, offset_seconds=-.25, meter=[6, 8])
    first = [dict(start=0, end=.5, midi=65), dict(start=1, end=1.5, midi=67)]
    second = [dict(start=1.5, end=2, midi=71), dict(start=2.25, end=2.5, midi=70)]
    sustain = [dict(start=2.75, end=6., midi=69)]
    notes = first + second + sustain
    before = deepcopy(notes)
    a, b = first + sustain, second
    forward = branch_agreement(notes, [a, b], **args)
    assert [(x['measure'], x['closerBranch']) for x in forward] == [(1, 0), (2, 1), (3, None)]
    assert [x['closerBranch'] for x in branch_agreement(notes[::-1], [b, a], **args)] == [1, 0, None]
    assert notes == before


def test_bar_agreement_counts_ambiguous_events_and_rejects_duplicate_votes():
    args = dict(bpm=60, offset_seconds=0., meter=[4, 4])
    notes = [dict(start=i * .5, end=(i + 1) * .5, midi=60 + i) for i in range(7)]
    for pair in [[notes, notes], [[], []], [notes[:2], []], [notes[:3], notes[3:]]]:
        result = branch_agreement(notes, pair, **args)[0]
        assert result['closerBranch'] is None
        assert result['attacks'] == 7
    tiny = [dict(n, end=n['start']+.1) for n in notes]
    assert branch_agreement(notes, [tiny * 4, []], **args)[0]['exclusiveAttacks'] == [0, 0]
    assert branch_agreement(notes[:1] * 4, [notes, []], **args)[0]['closerBranch'] is None
    lengths = [notes[0], dict(notes[0], end=.25)]
    assert branch_agreement(lengths, [notes, []], **args)[0]['exclusiveAttacks'] == [1, 0]
    chord = [notes[0], dict(notes[0], midi=64)]
    assert branch_agreement(chord, [notes, []], **args)[0]['exclusiveAttacks'] == [0, 0]
    assert branch_agreement(tiny[:2], [tiny, []], **args)[0]['closerBranch'] is None
    octave = [dict(n, midi=n['midi']+12) for n in notes]
    assert branch_agreement(notes, [octave, []], **args)[0]['closerBranch'] is None
    for override in [dict(meter=[4, 0]), dict(bpm=0), dict(offset_seconds=float('nan'))]:
        with pytest.raises(ValueError):
            branch_agreement(notes, [notes, []], **(args | override))


def test_probe_binds_all_three_reads_and_reports_without_editing(tmp_path):
    """Exercise the local job layout using a synthetic stereo take, no models."""
    probe = runpy.run_path(str(Path(__file__).parents[1] / 'scripts/probe-vocal-register.py'))['probe']
    total, tracks, args = make_take(tmp_path, sr=44100)
    mono, sr = sf.read(args['vocal_path'])
    job, stems, reads = [tmp_path / name for name in ('draft', 'stems', 'reads')]
    for folder in (job / 'game', stems, reads / 'lead', reads / 'backing'):
        folder.mkdir(parents=True)

    def save(path, value):
        path.write_text(json.dumps(value), encoding='utf-8')

    mix = job / 'analysis.wav'
    paths = {'vocals': job / 'stem-vocals.wav', 'lead': stems / 'lead.wav', 'backing': stems / 'backing.wav'}
    stereo = np.column_stack([mono, mono])
    for path, gain in [(mix, 1.), (paths['vocals'], 1.), (paths['lead'], .6), (paths['backing'], .4)]:
        sf.write(path, stereo * gain, sr, subtype='FLOAT')
    hashes = stem_hashes(paths)
    save(stems / 'evidence.json', dict(sha256=KARA2_SHA256, input=str(paths['vocals']),
                                     stemSha256=hashes, sampleRate=sr, samples=len(mono)))
    save(job / 'multi-source-cache.json', dict(audioSha256=file_sha256(mix)))
    weights = {s + '.onnx': 'b' * 64 for s in ('encoder', 'segmenter', 'estimator', 'dur2bd', 'bd2dur')}
    seconds = len(mono) / sr
    spec = dict(model='medium', steps=8, referenceUsed=False, language='zh',
                thresholds=[.2, .2], startSeconds=0, seconds=seconds, modelHashes=weights)
    meta = {r: dict(spec, sourceAudio=str(p), sourceSha256=hashes[r]) for r, p in paths.items()}
    manifest = dict(tempo=args['bpm'], timeSignature=[4, 4],
                    originalAudio=dict(tempo=args['bpm'], duration=seconds,
                    offsetSeconds=args['offset_seconds']), source=dict(kind='audio', analysis=dict(
                    rhythm=dict(bpm=args['bpm'], offsetSeconds=args['offset_seconds']),
                    game=dict(inference=meta['vocals']))))
    save(job / 'project.json', manifest)
    save(job / 'game/raw.json', dict(meta['vocals'], events=total))
    for name, events in zip(('lead', 'backing'), tracks):
        save(reads / name / 'raw.json', dict(meta[name], events=events))
    before = {f: file_sha256(f) for f in tmp_path.rglob('*') if f.is_file()}
    result = probe(job, stems, reads)
    assert result['reviewOnly'] and not result['claimsSingerIdentity']
    assert result['meter'] == [4, 4] and result['branchAgreement']
    assert {result['branchOrder'][item['closerBranch']]
            for item in result['branchAgreement'] if item['closerBranch'] is not None} == {'lead'}
    assert result['stemSha256'] == hashes
    assert [r['support'] for r in result['windows']] == ['local', 'repeat']
    assert result['rawSha256']['lead'] == before[reads / 'lead/raw.json']
    assert before == {f: file_sha256(f) for f in tmp_path.rglob('*') if f.is_file()}

    # A file from the wrong branch can have a plausible clock and melody.
    save(reads / 'lead/raw.json', dict(meta['backing'], events=tracks[0]))
    with pytest.raises(ValueError, match='GAME recognition'):
        probe(job, stems, reads)
    save(reads / 'lead/raw.json', dict(meta['lead'], events=tracks[0]))
    save(job / 'multi-source-cache.json', dict(audioSha256='0' * 64))
    with pytest.raises(ValueError, match='Changed mixture'):
        probe(job, stems, reads)
    paths['lead'].write_bytes(paths['backing'].read_bytes())
    with pytest.raises(ValueError, match='KARA2 receipt'):
        probe(job, stems, reads)
