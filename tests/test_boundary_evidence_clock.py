import json

import numpy as np
import pytest

from server import lyrics_alignment as sofa
from server.game_align import chunk_windows


def model_stub(monkeypatch):
    calls = []
    monkeypatch.setattr(sofa, '_load_network', lambda _: {'revision': 'test'})

    def forward(_, audio, start, end):
        calls.append((start, end))
        # The same time in two contexts deliberately gets a different posterior.
        return None, np.full(round((end - start) * 100), .9 if start == 0 else .2), .01

    monkeypatch.setattr(sofa, '_forward', forward)
    return calls


def test_overlap_keeps_full_model_input_but_measures_each_time_only_once(tmp_path, monkeypatch):
    calls = model_stub(monkeypatch)
    input_file = tmp_path / 'audio'; input_file.write_bytes(b'test')
    raw = {'segments': [{'offsetSeconds': 0., 'durationSeconds': 2., 'ownedOnsets': [0., 1.5]},
                        {'offsetSeconds': 1., 'durationSeconds': 2., 'ownedOnsets': [.5, 2.]}]}
    out = tmp_path / 'curve.npz'
    meta = sofa.boundary_curve(input_file, chunk_windows(raw), input_file, out)
    with np.load(out, allow_pickle=False) as stored:
        t, e = stored['time'], stored['edge']
        assert np.all(np.diff(t) > 0) and len(t) == 300
        np.testing.assert_allclose(t, np.arange(300) / 100)
        assert max(e[(t >= 1.51) & (t < 1.9)]) == .2
        assert min(e[(t > 1.1) & (t < 1.49)]) == .9
    assert calls == [(0., 2.), (1., 3.)]
    assert meta['contextFramesExcluded'] == 100 and meta['referenceNotesUsed'] is False
    assert json.loads(out.with_suffix('.json').read_text())['frameClock'] == 'game-owned-frames-1'


def test_gaps_in_the_recording_are_not_filled(tmp_path, monkeypatch):
    calls = model_stub(monkeypatch)
    src = tmp_path / 'src'; src.write_bytes(b'test')
    out = tmp_path / 'curve.npz'
    sofa.boundary_curve(src, [[0, .5], [1., 1.8]], src, out)
    with np.load(out, allow_pickle=False) as stored:
        assert not np.any((stored['time'] >= .5) & (stored['time'] < 1.))
    assert calls == [(0, .5), (1., 1.8)]


@pytest.mark.parametrize('windows', [
    [[0, 2], [1, 3]], [[0, 2, 0, 1.8], [1, 3, 1.5, 3]], [[1, 2, .5, 2]],
    [[0, float('nan')]], [[0, 1, .2, .2]], [[2, 3], [0, 1]],
])
def test_ambiguous_or_invalid_ownership_rejected_before_inference(windows, tmp_path, monkeypatch):
    calls = model_stub(monkeypatch)
    with pytest.raises(ValueError):
        sofa.boundary_curve(tmp_path/'unused', windows, tmp_path/'unused', tmp_path/'curve.npz')
    assert not calls and not (tmp_path/'curve.npz').exists()
