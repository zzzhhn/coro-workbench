import importlib.util
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from server.separator_stems import file_sha256

spec = importlib.util.spec_from_file_location('duet_scores', Path(__file__).resolve().parents[1] / 'scripts/score-vocal-duet.py')
scores = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scores)


def example(root):
    vocals = root / 'stem-vocals.wav'
    sf.write(vocals, np.ones(44100), 44100)
    branches = {}
    for ix, side in enumerate(('x', 'y')):
        path = root / f'branch-{side}.wav'
        sf.write(path, np.full(24000, (1 + ix) / 4), 24000, subtype='FLOAT')
        branches[side] = {'file': path.name, 'sha256': file_sha256(path)}
    receipt = {'version': 'anonymous-duet-probe-1', 'inputSha256': file_sha256(vocals), 'singlePass': True,
        'claimsSingerIdentity': False, 'weightsSha256': scores.probe.WEIGHTS, 'settingsSha256': scores.probe.SETTINGS,
        'startFrame': 0, 'endFrame': 44100, 'inputSampleRate': 44100, 'framesPerBranch': 24000,
        'outputSampleRate': 24000, 'branches': branches}
    return vocals, receipt


@pytest.mark.parametrize('case', ['good', 'swapped', 'wrong-input', 'offset', 'truncated', 'clock', 'role', 'forged-model', 'redirected'])
def test_only_complete_unordered_outputs_from_the_same_formal_vocal_recording(tmp_path, case):
    vocals, receipt = example(tmp_path)
    existing = deepcopy(receipt)
    if case == 'swapped':
        receipt['branches']['x']['sha256'] = receipt['branches']['y']['sha256']
    elif case == 'wrong-input':
        receipt['inputSha256'] = '0' * 64
    elif case == 'offset':
        receipt['startFrame'] = 1
    elif case == 'truncated':
        receipt['endFrame'] -= 1
    elif case == 'clock':
        receipt['outputSampleRate'] = 44100
    elif case == 'role':
        receipt['claimsSingerIdentity'] = True
    elif case == 'forged-model':
        receipt['weightsSha256'] = '0' * 64
    elif case == 'redirected':
        (tmp_path / 'branch-x.wav').rename(tmp_path / 'other.wav')
        (tmp_path / 'branch-x.wav').symlink_to(tmp_path / 'other.wav')
    if case != 'good':
        with pytest.raises(ValueError):
            scores.checked_branches(tmp_path, receipt, vocals)
    else:
        assert scores.checked_branches(tmp_path, receipt, vocals) == {s: tmp_path / f'branch-{s}.wav' for s in ('x', 'y')}
        assert existing == receipt
