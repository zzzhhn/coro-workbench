#!/usr/bin/env python3
"""Compare unsigned duet branches on an existing upload's notation clock, offline."""
import argparse
import importlib.util
import math
import sys
from pathlib import Path

import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.branch_score_review import _check_raw, _line, transcribe_branch_file
from server.game import model_root
from server.separator_stems import file_sha256
from server.storage import atomic_json, read_json

spec = importlib.util.spec_from_file_location('duet_probe', Path(__file__).with_name('probe-vocal-duet.py'))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def checked_branches(folder, receipt, vocals):
    source = sf.info(vocals)
    if (receipt.get('version') != 'anonymous-duet-probe-1' or receipt.get('singlePass') is not True
            or receipt.get('claimsSingerIdentity') is not False or receipt.get('weightsSha256') != probe.WEIGHTS
            or receipt.get('settingsSha256') != probe.SETTINGS or receipt.get('inputSha256') != file_sha256(vocals)
            or (receipt.get('startFrame'), receipt.get('endFrame'), receipt.get('inputSampleRate'))
            != (0, source.frames, source.samplerate) or receipt.get('outputSampleRate') != probe.RATE
            or set(receipt.get('branches', {})) != {'x', 'y'}):
        raise ValueError('Expected unsigned full-duration branches from this exact recording')
    paths = {}
    for side, record in receipt['branches'].items():
        path = folder / f'branch-{side}.wav'
        if (path.is_symlink() or not path.is_file() or record.get('file') != path.name
                or file_sha256(path) != record.get('sha256')):
            raise ValueError('Missing, reordered or changed branch')
        stream = sf.info(path)
        if ((stream.samplerate, stream.channels, stream.frames) != (probe.RATE, 1, receipt.get('framesPerBranch'))
                or abs(stream.frames - source.frames * probe.RATE / source.samplerate) > 1.001):
            raise ValueError('Branch sample clocks differ')
        paths[side] = path
    return paths


class OfflineStatus:
    @staticmethod
    def check_cancelled():
        pass  # Ctrl-C unwinds run_helper, including its child process.


def score(job, folder, out):
    job, folder, out = (p.resolve() for p in (job, folder, out))
    if out.is_relative_to(job) or out.is_relative_to(folder) or out.exists():
        raise ValueError('Use a new directory outside the preserved upload and input branches')
    project_path, source, receipt_path = job / 'project.json', job / 'stem-vocals.wav', folder / 'receipt.json'
    project_hash, receipt_hash = file_sha256(project_path), file_sha256(receipt_path)
    project, receipt = read_json(project_path), read_json(receipt_path)
    paths = checked_branches(folder, receipt, source)
    analysis, audio = project['source']['analysis'], project['originalAudio']
    grid, meter = analysis['rhythm'], project['timeSignature']
    seconds = sf.info(source).duration
    if (project['source']['kind'] != 'audio' or not 0 < grid['bpm'] <= 1000 or not math.isfinite(grid['offsetSeconds'])
            or any(not math.isclose(a, b, abs_tol=.00001) for a, b in (
                (grid['bpm'], project['tempo']), (grid['bpm'], audio['tempo']),
                (grid['offsetSeconds'], audio['offsetSeconds']), (seconds, audio['duration'])))):
        raise ValueError('Original recording and notation clocks differ')
    formal = analysis['game']['inference']
    weights = {p + '.onnx': file_sha256(model_root() / 'medium' / (p + '.onnx'))
               for p in ('encoder', 'segmenter', 'estimator', 'dur2bd', 'bd2dur')}
    _check_raw(formal, source, receipt['inputSha256'], seconds, weights)
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    lines = {}
    for side in ('x', 'y'):
        path, target = paths[side], out / side
        target.mkdir()
        expected = receipt['branches'][side]['sha256']
        notes, details, raw = transcribe_branch_file(path, target, OfflineStatus(), grid, project['key'], expected, side)
        _check_raw(raw, path, expected, seconds, weights)
        if read_json(target / 'models.json')['errors']:
            raise ValueError('Missing pitch contour for offline branch')
        lines[side] = {'notes': _line(notes, details['timing'], '', project['measures'] * meter[0] * 4 / meter[1], seconds),
                       'inputSha256': expected, 'gameSha256': file_sha256(target / 'raw.json'),
                       'fcpeSha256': file_sha256(target / 'vocals-fcpe.npz'), 'notation': details['version']}
    if (checked_branches(folder, receipt, source) != paths or lines['x']['notation'] != lines['y']['notation']
            or file_sha256(project_path) != project_hash or file_sha256(receipt_path) != receipt_hash):
        raise ValueError('Inputs changed during recognition')
    result = {'version': 'anonymous-duet-scores-1', 'projectSha256': project_hash, 'receiptSha256': receipt_hash,
              'bpm': grid['bpm'], 'offsetSeconds': grid['offsetSeconds'], 'key': project['key'], 'timeSignature': meter,
              'measures': project['measures'], 'modelHashes': weights, 'seconds': seconds, 'steps': 8, 'lyricsUsed': False,
              'claimsSingerIdentity': False, 'branches': lines}
    atomic_json(out / 'result.json', result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('job', 'branches', 'out'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    score(args.job, args.branches, args.out)
