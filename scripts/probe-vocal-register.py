#!/usr/bin/env python3
"""Audit octave openings and branch agreement from a job and two KARA2 GAME reads.

Run locally. Writes JSON to stdout. No project edits, downloads or foreground decisions.
"""
import argparse
import json
import math
import re
import sys
from pathlib import Path

import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.branch_score_review import _check_raw
from server.separator_stems import KARA2_SHA256, file_sha256, stem_hashes
from server.storage import read_json
from server.vocal_register_review import VERSION, _events, branch_agreement, register_candidates


def probe(job, stems, reads):
    job, stems, reads = [p.resolve() for p in (job, stems, reads)]
    doc = read_json(job / 'project.json')
    analysis = doc['source']['analysis']
    grid, audio = analysis['rhythm'], doc['originalAudio']
    bpm, offset = grid['bpm'], grid['offsetSeconds']
    main = job / 'stem-vocals.wav'
    mix = job / 'analysis.wav'
    paths = {'vocals': main, 'lead': stems / 'lead.wav', 'backing': stems / 'backing.wav'}
    hashes = stem_hashes(paths)
    manifest = read_json(stems / 'evidence.json')
    clock = sf.info(main)
    seconds = clock.duration
    if (manifest.get('sha256') != KARA2_SHA256 or manifest.get('input') != str(main)
            or manifest.get('stemSha256') != hashes or len(set(hashes.values())) != len(paths)
            or manifest.get('sampleRate') != 44100 or manifest.get('samples') != clock.frames):
        raise ValueError('KARA2 receipt does not match the vocal input and both branches')
    mix_hash = file_sha256(mix)
    if mix_hash != read_json(job / 'multi-source-cache.json')['audioSha256']:
        raise ValueError('Changed mixture')
    for path in [mix, *paths.values()]:
        info = sf.info(path)
        if (info.samplerate, info.channels, info.frames) != (44100, 2, clock.frames):
            raise ValueError('Branch and recording clocks differ')
    if (doc['source']['kind'] != 'audio'
            or any(not math.isclose(a, b, abs_tol=1e-5, rel_tol=0.) for a, b in (
                (bpm, doc['tempo']), (bpm, audio['tempo']), (offset, audio['offsetSeconds']),
                (seconds, audio['duration'])))):
        raise ValueError('Score and recording clocks differ')
    formal = analysis['game']['inference']
    weights = formal['modelHashes']
    if (set(weights) != {p + '.onnx' for p in ('encoder', 'segmenter', 'estimator', 'dur2bd', 'bd2dur')}
            or not all(re.fullmatch(r'[a-f0-9]{64}', h) for h in weights.values())):
        raise ValueError('Missing model hashes')
    _check_raw(formal, main, hashes['vocals'], seconds, weights)
    rows = {}
    raw_hashes = {}
    for label, path in paths.items():
        raw_path = job / 'game/raw.json' if label == 'vocals' else reads / label / 'raw.json'
        raw = read_json(raw_path)
        raw_hashes[label] = file_sha256(raw_path)
        _check_raw(raw, path, hashes[label], seconds, weights)
        rows[label] = raw['events']
        if any(end > seconds + .01 for _, end, _ in _events(rows[label])):
            raise ValueError('Event outside the recording')
    order = sorted(('lead', 'backing'), key=lambda name: _events(rows[name]))
    tracks = [rows[name] for name in order]
    windows = register_candidates(rows['vocals'], tracks,
                                  vocal_path=main, mixture_path=mix, bpm=bpm, offset_seconds=offset)
    meter = doc.get('timeSignature')
    agreement = None if meter is None else branch_agreement(
        rows['vocals'], tracks, bpm=bpm, offset_seconds=offset, meter=meter)
    return {'version': VERSION, 'reviewOnly': True, 'claimsSingerIdentity': False,
            'bpm': bpm, 'offsetSeconds': offset, 'seconds': seconds, 'stemSha256': hashes,
            'mixtureSha256': mix_hash, 'modelHashes': weights, 'rawSha256': raw_hashes,
            'branchOrder': order, 'windows': windows, 'meter': meter, 'branchAgreement': agreement}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('job', 'stems', 'reads'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    print(json.dumps(probe(args.job, args.stems, args.reads), indent=2, allow_nan=False))
