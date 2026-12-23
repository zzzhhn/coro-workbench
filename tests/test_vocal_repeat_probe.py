"""Synthetic repeated layers. No voices, song-specific grid or checkpoints."""
import json
import runpy
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, chirp, sosfilt


probe = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts' / 'probe-vocal-repeat.py'))
compare = probe['compare']
audition = probe['audition']
RATE = 24000


def layers(lag=-103):
    rng = np.random.default_rng(55)
    t = np.arange(RATE * 2) / RATE

    def source(f):
        tone = chirp(t, f, 2, f * 1.75, method='quadratic')
        air = sosfilt(butter(2, [350, 2700], 'bandpass', fs=RATE, output='sos'), rng.normal(size=len(t)))
        return (.07 * tone + .14 * air) * np.sin((t * 2.1 + f) * np.pi) ** 2

    x, old, bed, new = (source(f) for f in [502, 845, 1823, 316])
    repeat = np.roll(x, lag)
    if lag < 0:
        repeat[lag:] = 0
    elif lag:
        repeat[:lag] = 0
    return x, old, bed, new, repeat


@pytest.mark.parametrize('lag', [-103, 0, 92])
def test_shared_layer_across_two_foregrounds(lag):
    x, old, bed, new, repeat = layers(lag)
    target = new + repeat + bed
    recovered, info = compare(old + x + bed, target, RATE, bed, bed)
    assert info['suggested'] and info['reviewOnly']
    assert info['lagSamples'] == lag
    assert np.corrcoef(recovered, repeat)[0, 1] > np.corrcoef(target, repeat)[0, 1] + .06


def test_same_bed_alone_is_not_the_repeated_phrase():
    x, old, bed, new, _ = layers()
    common, info = compare(x + old + bed, new + bed, RATE, bed, bed)
    assert not info['suggested'] and not common.any()


def test_silence_or_a_single_cut_tone_does_not_create_an_entry():
    t = np.arange(RATE * 2) / RATE
    note = np.sin(2 * np.pi * 440 * t)
    for target in [np.zeros_like(note), note, note * np.sin(t * 5) ** 2]:
        mask, info = compare(note, target, RATE)
        assert not info['suggested'] and not mask.any()


def test_empty_region_of_target_never_inherits_reference_audio():
    x, old, _, new, repeat = layers()
    target = new + repeat
    target[8000:26000] = 0
    shared, info = compare(old + x, target, RATE)
    assert info['suggested']
    assert np.max(abs(shared[13000:21000])) < 1e-6


def test_additive_private_excerpts_and_no_overwrite(tmp_path):
    x, old, bed, new, repeat = layers()
    recording = np.concatenate([old + x + bed, new + repeat + bed, bed, bed])
    path = tmp_path / 'stem.wav'
    sf.write(path, np.stack([recording, recording], axis=1), RATE, subtype='FLOAT')
    args = dict(reference=0, target=2, reference_bed=4, target_bed=6, duration=2)
    dest = tmp_path / 'private'
    info = audition(path, dest, **args)
    assert info['suggested'] and info == json.loads((dest / 'review.json').read_text())
    shared, rate = sf.read(dest / 'shared.wav')
    other, _ = sf.read(dest / 'residual.wav')
    assert rate == RATE
    np.testing.assert_allclose(shared + other, recording[2 * RATE:4 * RATE], atol=1e-6)
    with pytest.raises(FileExistsError):
        audition(path, dest, **args)
    for t in [-.1, 1.98, 5, 8, float('nan')]:
        with pytest.raises(ValueError):
            audition(path, dest, **{**args, 'target': t})


def test_unrelated_or_invalid_excerpts(tmp_path):
    _, old, _, new, _ = layers()
    path = tmp_path / 'source.wav'
    sf.write(path, np.r_[old, new], RATE)
    dest = tmp_path / 'audit'
    assert not audition(path, dest, reference=0, target=2, duration=2)['suggested']
    assert [p.name for p in dest.iterdir()] == ['review.json']
    with pytest.raises(ValueError):
        compare(old, new[:-1], RATE)
    old[0] = np.nan
    with pytest.raises(ValueError):
        compare(old, new, RATE)
