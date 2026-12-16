"""Offline diagnostic: does an explicitly isolated phrase pickup identify one anonymous output?

Input times are supplied by the researcher, not detected. No tracking across
handovers, inferred member identity, score edits or fallback to a louder singer.
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf


def block_vote(mix, x, y):
    mix = mix - mix.mean()
    energy = np.dot(mix, mix)
    if energy / len(mix) < 10 ** (-45 / 10):
        return None
    branches = [s - s.mean() for s in (x, y)]
    powers = [np.dot(s, s) for s in branches]
    for j, s in enumerate(branches):
        if powers[j] <= 0 or powers[j] < 10 ** .6 * powers[1 - j]:
            continue
        projection = np.dot(mix, s)
        if projection / energy >= .5 and abs(projection) >= .75 * np.sqrt(energy * powers[j]):
            return ('x', 'y')[j]
    return None


def check(mix_path, x_path, y_path, cues):
    if not isinstance(cues, list) or len(cues) > 4096:
        raise ValueError('Expected a list of explicit pickup intervals')
    with ExitStack() as stack:
        streams = [stack.enter_context(sf.SoundFile(p)) for p in (mix_path, x_path, y_path)]
        rate, frames = streams[0].samplerate, streams[0].frames
        if any(f.samplerate != rate or f.frames != frames or f.channels != 1 for f in streams):
            raise ValueError('Expected three mono files on the same sample clock')
        rows = []
        previous_end = 0
        for cue in cues:
            if (not isinstance(cue, (tuple, list)) or len(cue) != 2 or
                    any(type(t) not in (int, float) or not math.isfinite(t) or not 0 <= t <= frames / rate for t in cue) or
                    abs(cue[1] - cue[0] - 1.5) > 1e-7):
                raise ValueError('Expected an explicitly supplied, complete 1.5-second pickup')
            bounds = [round((cue[0] + .5 * k) * rate) for k in range(4)]
            if bounds[0] < previous_end or bounds[-1] > frames:
                raise ValueError('Pickups may not overlap or run past the recording')
            for stream in streams:
                stream.seek(bounds[0])
            votes = []
            for lo, hi in zip(bounds, bounds[1:]):
                data = [f.read(hi - lo, dtype='float64') for f in streams]
                if any(len(v) != hi - lo or not np.isfinite(v).all() for v in data):
                    raise ValueError('Non-finite or incomplete pickup signal')
                votes.append(block_vote(*data))
            decisive = set(votes) - {None}
            side = next(iter(decisive)) if len(decisive) == 1 and votes.count(None) <= 1 else None
            rows.append({'pickup': list(cue), 'votes': votes, 'branch': side})
            previous_end = bounds[-1]
        return rows


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('mix', 'x', 'y', 'cues', 'out'):
        parser.add_argument('--' + name, required=True, type=Path)
    args = parser.parse_args()
    files = {key: getattr(args, key) for key in ('mix', 'x', 'y', 'cues')}
    hashes = {key: digest(path) for key, path in files.items()}
    items = check(args.mix, args.x, args.y, json.loads(args.cues.read_bytes()))
    if hashes != {key: digest(path) for key, path in files.items()}:
        raise ValueError('A cue or source changed during the check')
    with args.out.open('x') as output:
        json.dump({'version': 'relay-pickup-probe-1', 'inputs': hashes, 'script': digest(Path(__file__)),
                   'pickups': items, 'identifiesSinger': False}, output, indent=2, allow_nan=False)
