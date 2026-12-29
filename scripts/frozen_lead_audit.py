"""Score only. No recognition, transposition, reference-guided warping or candidate filtering.

python -m scripts.frozen_lead_audit reference.json LOCKED_SHA256 candidates.json
python -m scripts.frozen_lead_audit reference.json LOCKED_SHA256 --source draft.json --arrangement first.json
Input stages contain chronological pitched attacks in original recording seconds.
Supply the pinned digest independently of candidates. Keep material local.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path

from scripts.lead_stage_audit import compare, _validate


def recording_stages(source, arrangement=None):
    """Read attacks on the upload clock, including source bars removed by an arrangement.

    Never infer a transposition, alignment shift or melody from the reference.
    A missing source phrase still counts against recall. A new coda without
    an original bar has no valid comparison clock for recorded attacks.
    """
    audio = source['originalAudio']
    tempo, offset = audio['tempo'], audio['offsetSeconds']
    numerator, denominator = source['timeSignature']
    bar = numerator * 4 / denominator
    if (source.get('arrangement') or not 0 < tempo < math.inf or not 0 < bar < math.inf
            or not math.isfinite(offset) or source.get('tempoChanges')):
        raise ValueError('Need a fixed original audio clock')
    digest = source['source']['analysis']['leadEventAnchors']['uploadSha256']

    def attacks(project):
        meta = project.get('arrangement', {})
        info = project['source']
        if (info['kind'] != 'audio' or info['pipeline']['jobId'] != source['id']
                or project['timeSignature'] != source['timeSignature'] or project['tempo'] != tempo
                or meta.get('options', {}).get('transpose')):
            raise ValueError('Expected the same untransposed audio job and beat clock')
        bars = meta.get('measureMap') if project is not source else list(range(1, source['measures']+1))
        mapped = [b for b in bars or [] if b is not None]
        if (not mapped or len(bars) != project['measures'] or mapped != sorted(set(mapped))
                or any(type(b) is not int or not 1 <= b <= source['measures'] for b in mapped)):
            raise ValueError('Need a unique ordered measure map')
        result = []
        for part in project['parts']:
            if part['role'] != 'lead':
                continue
            notes = {n['id']: n for n in part['notes']}
            if len(notes) != len(part['notes']):
                raise ValueError('Duplicate lead identity')
            continuations = set()
            for n in notes.values():
                if not math.isfinite(n['duration']) or n['duration'] <= 0:
                    raise ValueError('Invalid lead duration')
                if n.get('tieTo'):
                    nxt = notes.get(n['tieTo'])
                    if (not nxt or nxt['id'] in continuations or nxt['midi'] != n['midi']
                            or not nxt['start'] > n['start']
                            or abs(n['start'] + n['duration'] - nxt['start']) > 1e-6):
                        raise ValueError('Invalid lead tie')
                    continuations.add(nxt['id'])
            for key, n in notes.items():
                if (n.get('midi') is None or n.get('velocity', 1) <= 0 or n.get('vocalDelivery') == 'spoken'
                        or n.get('vocalTask') not in (None, 'recorded-lead')):
                    continue
                if key in continuations:
                    continue
                tail = n
                while tail.get('tieTo'):
                    tail = notes[tail['tieTo']]
                t = n['start']
                stop = tail['start'] + tail['duration']
                first = math.floor(t / bar)
                last = math.ceil((stop - 1e-7) / bar) - 1
                if (not 0 <= first <= last < len(bars) or not bars[first]
                        or any(bars[i] != bars[first] + i - first for i in range(first, last+1))):
                    raise ValueError('No recording clock for a lead event')
                start = offset + (t + (bars[first]-first-1)*bar) * 60 / tempo
                result.append(dict(id=key, start=start, end=start+(stop-t)*60/tempo, midi=n['midi']))
        result.sort(key=lambda n: n['start'])
        if any(a['end'] > b['start'] + 1e-6 for a, b in zip(result, result[1:])):
            raise ValueError('Overlapping leads need separate melody lanes')
        return result

    stages = {'draft': attacks(source)}
    if arrangement is not None:
        stages['solo'] = attacks(arrangement)
    return dict(audioSha256=digest, stages=stages)


def evaluate(payload, pinned, candidates):
    if hashlib.sha256(payload).hexdigest() != pinned:
        raise ValueError('Reference changed after freeze')
    ref = json.loads(payload)
    audio = ref['audioSha256']
    if (ref['schema'] != 1 or ref['purpose'] != 'evaluation-only' or not isinstance(audio, str)
            or len(audio) != 64 or any(c not in '0123456789abcdef' for c in audio)
            or audio != candidates['audioSha256']):
        raise ValueError('Expected an evaluation reference for the same recording')
    windows = ref['windows']
    stop = 0.
    for a, b in windows:
        if not (stop <= a < b and math.isfinite(b)):
            raise ValueError('Invalid or overlapping evaluation windows')
        stop = b

    def inside(note):
        return any(a <= note['start'] < b for a, b in windows)

    events = ref['events']
    _validate(events)
    if (not all(inside(x) and x['role'] in ('lead', 'response', 'delay') for x in events)
            or len({x['id'] for x in events}) != len(events)):
        raise ValueError('Invalid reference event, role or evaluation window')
    lead = [x for x in events if x['role'] == 'lead']
    if any(a['end'] > b['start'] + 1e-6 for a, b in zip(lead, lead[1:])):
        raise ValueError('Expected a single chronological reference lead')
    if not candidates['stages']:
        raise ValueError('No stages')
    results = {}
    for label, notes in candidates['stages'].items():
        _validate(notes)
        take = [x for x in notes if inside(x)]
        scores = compare(lead, take, ref['tolerance'], ordered=True)
        strict = compare(lead, take, .05, ordered=True)
        hit = {i for i, _ in scores['pairs']}
        def group(review):
            indices = {i for i, x in enumerate(lead) if bool(x.get('review')) == review}
            return dict(count=len(indices), hits=len(indices & hit))
        results[label] = dict(**scores, f1At50ms=strict['f1'], outside=len(notes)-len(take),
                              pending=group(True), remaining=group(False),
                              missedIds=[lead[i]['id'] for i in scores['missed']],
                              extraIds=[take[j]['id'] for j in scores['extra']])
    return dict(referenceSha256=pinned, audioSha256=audio, status=ref['status'],
                toleranceSeconds=ref['tolerance'], stages=results)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('sha256')
    parser.add_argument('candidates', type=Path, nargs='?')
    parser.add_argument('--source', type=Path)
    parser.add_argument('--arrangement', type=Path)
    args = parser.parse_args()
    if bool(args.source) == bool(args.candidates) or (args.arrangement and not args.source):
        parser.error('Provide candidates JSON or --source with optional --arrangement')
    data = (recording_stages(json.loads(args.source.read_bytes()),
                             json.loads(args.arrangement.read_bytes()) if args.arrangement else None)
            if args.source else json.loads(args.candidates.read_bytes()))
    print(json.dumps(evaluate(args.reference.read_bytes(), args.sha256, data), allow_nan=False))
