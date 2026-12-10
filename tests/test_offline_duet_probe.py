import importlib.util
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf


spec = importlib.util.spec_from_file_location(
    'duet_probe', Path(__file__).resolve().parents[1] / 'scripts/probe-vocal-duet.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def test_native_slice_before_fold_down(tmp_path):
    audio = tmp_path / 'stereo.wav'
    sr = 44100
    rng = np.random.default_rng(42)
    samples = rng.uniform(-.6, .6, (sr * 2, 2)).astype('float32')
    sf.write(audio, samples, sr, subtype='FLOAT')
    mono, rate, start, end = probe.read_mono(audio, .4, 1.7)
    assert (rate, start, end) == (sr, round(.4 * sr), round(1.7 * sr))
    np.testing.assert_array_equal(mono, samples[start:end].mean(axis=1))
    for a, b in [(-.1, .9), (.9, .8), (0, 2.1), (1., 1.1), (float('nan'), 1.7)]:
        with pytest.raises(ValueError):
            probe.read_mono(audio, a, b)


def test_pinned_files_required_before_model_deserialization(tmp_path):
    (tmp_path / 'vocals.pth').write_bytes(b'not the pinned checkpoint')
    (tmp_path / 'vocals.json').write_text('{}')
    with pytest.raises(ValueError, match='fingerprint'):
        probe.load_model(tmp_path)


def test_two_distinct_files_neither_named_solo(tmp_path):
    x = np.arange(24000, dtype='float32') / 48000
    y = np.stack([x, -x])
    records = probe.write_branches(tmp_path, y, len(x))
    assert list(records) == ['x', 'y']
    for index, (side, record) in enumerate(records.items()):
        path = tmp_path / record['file']
        assert record == {'file': f'branch-{side}.wav', 'sha256': probe.digest(path)}
        pcm, sr = sf.read(path, dtype='float32')
        assert sr == 24000
        np.testing.assert_array_equal(pcm, y[index])
    with pytest.raises(FileExistsError):
        probe.write_branches(tmp_path, y[::-1], len(x))


@pytest.mark.parametrize('samples,n', [(np.zeros((1, 100)), 100),
    (np.zeros((2, 99)), 100), (np.full((2, 100), np.nan), 100)])
def test_invalid_output_never_leaves_a_successful_branch(tmp_path, samples, n):
    with pytest.raises(ValueError):
        probe.write_branches(tmp_path, samples, n)
    assert not list(tmp_path.iterdir())
