"""Compare frozen lead candidates on one recording clock. Never runs recognition.

Use a JSON object with reference and stages, e.g. reference = [{start, end,
midi}, ...] in recording seconds, stages = {raw: [...], solo: [...]}. Each
list represents attacks, not tied continuations. Supply a score transcription
or an independently prepared reference, never a candidate's own stem as truth.
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment


def _validate(events):
    if not isinstance(events, list):
        raise ValueError('Expected a list of attacks')
    for n in events:
        if (not isinstance(n, dict) or type(n.get('midi')) is not int or not 0 <= n['midi'] < 128
                or not all(type(n.get(k)) in (int, float) and math.isfinite(n[k]) for k in ('start', 'end'))
                or n['start'] >= n['end'] or n.get('vocalDelivery') == 'spoken'):
            raise ValueError('Expected pitched attacks and finite, increasing recording times')


def _pair(ref, take, tolerance, octave=False):
    if not ref or not take:
        return []
    distance = np.abs(np.subtract.outer([n['start'] for n in ref], [n['start'] for n in take]))
    pitch = np.abs(np.subtract.outer([n['midi'] for n in ref], [n['midi'] for n in take]))
    legal = (distance <= tolerance + 1e-9) & (pitch == (12 if octave else 0))
    # Maximize cardinality first, then minimize total timing error among ties.
    penalty = (1 + min(distance.shape)) * (1 + tolerance)
    rows, cols = linear_sum_assignment(np.where(legal, distance, penalty))
    return [(int(i), int(j)) for i, j in zip(rows, cols) if legal[i, j]]


def _ordered_pairs(ref, take, tolerance):
    """Non-crossing alignment for a single line, then minimize onset error."""
    if any(b['start'] < a['start'] for line in (ref, take) for a, b in zip(line, line[1:])):
        raise ValueError('Ordered evaluation needs chronological attacks')
    # Keep a back-pointer only for legal matches. Equal scores share history.
    prev = [(0, 0., None)] * (len(take) + 1)
    for i, a in enumerate(ref):
        row = [prev[0]]
        for j, b in enumerate(take):
            best = prev[j + 1] if prev[j + 1][:2] >= row[-1][:2] else row[-1]
            dt = abs(a['start'] - b['start'])
            # JSON clocks rounded to microseconds can straddle the inclusive boundary.
            if dt <= tolerance + 1e-6 and a['midi'] == b['midi']:
                hits, error, path = prev[j]
                if (hits + 1, error - dt) > best[:2]:
                    best = (hits + 1, error - dt, (i, j, path))
            row.append(best)
        prev = row
    path, pairs = prev[-1][2], []
    while path:
        i, j, path = path
        pairs.append((i, j))
    return pairs[::-1]


def compare(ref, take, tolerance=.125, *, ordered=False):
    _validate(ref)
    _validate(take)
    if not ref or not math.isfinite(tolerance) or not 0 <= tolerance <= 1:
        raise ValueError('Provide a nonempty reference and an onset tolerance in [0, 1] seconds')
    pairs = (_ordered_pairs if ordered else _pair)(ref, take, tolerance)
    matched = {i for i, _ in pairs}
    used = {j for _, j in pairs}
    missed = [i for i in range(len(ref)) if i not in matched]
    extra = [j for j in range(len(take)) if j not in used]
    octave = _pair([ref[i] for i in missed], [take[j] for j in extra], tolerance, octave=True)
    # A held note can miss an attack without leaving silence.
    empty = []
    for i in missed:
        n = ref[i]
        if not any(min(n['end'], m['end']) > max(n['start'], m['start']) for m in take):
            empty.append(i)
    h = len(pairs)
    return dict(reference=len(ref), estimated=len(take), hits=h, pairs=pairs,
                precision=h / len(take) if take else None, recall=h / len(ref),
                f1=2 * h / (len(ref) + len(take)), missed=missed, extra=extra,
                octavePairs=[(missed[i], extra[j]) for i, j in octave], entirelySilent=empty)


def audit(data, tolerance=.125):
    ref, stages = data['reference'], data['stages']
    if not isinstance(stages, dict) or not stages:
        raise ValueError('No candidate stages')
    results = {k: compare(ref, v, tolerance) for k, v in stages.items()}
    return dict(toleranceSeconds=tolerance, stages=results)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--tolerance', type=float, default=.125)
    args = parser.parse_args()
    print(json.dumps(audit(json.loads(args.input.read_text()), args.tolerance), allow_nan=False))
