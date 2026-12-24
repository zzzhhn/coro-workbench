#!/usr/bin/env python3
"""Score two frozen Coro ensembles on the original recording clock, offline.

Evaluation only. No application imports, job access, search for a better shift,
octave folding, or reassignment of chairs to maximise agreement.
"""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile

import mir_eval
import numpy as np


@dataclass(frozen=True)
class Event:
    start: float
    end: float
    midi: int | None  # None means rhythmic speech, never a rest
    key: str
    task: str | None


def require(valid, message):
    if not valid:
        raise ValueError(message)


def read_bundle(path: Path):
    with path.open('rb') as handle:
        digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        with ZipFile(handle) as archive:
            names = archive.namelist()
            require(len(set(names)) == len(names) and archive.getinfo('manifest.json').file_size <= 30_000_000,
                    'Ambiguous bundle or oversized manifest')
            manifest = json.loads(archive.read('manifest.json'))
            require(manifest['format'] == 'coro-bundle' and manifest['version'] == 1, 'Expected a Coro v1 bundle')
            workspace = manifest['workspace']
            audio = workspace['source']['originalAudio']
            # A draft may play a decoded WAV but also carry the uploaded file.
            url = audio.get('fileUrl') or audio['url']
            assets = [a for a in manifest['assets'] if url == 'bundle:' + a['path']]
            require(len(assets) == 1, 'The original recording must be included in each bundle')
            asset = assets[0]
            size = archive.getinfo(asset['path']).file_size
            require(0 < size == asset['bytes'] <= 512_000_000, 'Invalid recording size')
            with archive.open(asset['path']) as stream:
                recording = hashlib.file_digest(stream, 'sha256').hexdigest()
            require(recording == asset['sha256'], 'Original recording digest mismatch')
    return workspace, {'bundle': digest, 'recording': recording}


def chair(part):
    role = part['role']
    if role == 'lead':
        return 'Solo'
    if role == 'percussion':
        return 'VP'
    label = re.sub(r'[ ._-]', '', part['shortName'].upper())
    require(role in ('harmony', 'bass') and re.fullmatch('[SATB][1-9]?', label)
            and (role == 'bass') == label.startswith('B'), 'Use unambiguous S1, S2, A, T, B etc. choir labels')
    return label


def events(part, bars, length, audio):
    def seconds(beat):
        return audio['offsetSeconds'] + beat * 60 / audio['tempo']

    for n in part['notes']:
        if n['midi'] is None or n.get('velocity', 1) == 0:
            continue
        require(type(n['midi']) is int and 0 <= n['midi'] <= 127 and n.get('velocity', 1) > 0,
                'Expected sounding notes with integer MIDI')
        require(not n.get('tieTo'), 'Compare unsplit attacks, not tied notation fragments')
        start, duration = n['start'], n['duration']
        first, last = math.floor(start / length), math.ceil((start + duration - 1e-8) / length) - 1
        require(duration > 0 and 0 <= first <= last < len(bars), 'Note outside the score')
        require(bars[last] - bars[first] == last - first, 'A note crosses a cut in the recording')
        beat = (bars[first] - 1) * length + start - first * length
        t, end = seconds(beat), seconds(beat + duration)
        require(0 <= t < end <= audio['duration'] + 1e-6, 'Unaligned note outside the recording')
        yield Event(t, end, None if n.get('vocalDelivery') == 'spoken' else n['midi'], n['id'], n.get('vocalTask'))


def tracks(workspace):
    source, score = workspace['source'], workspace['arrangement']
    audio = source['originalAudio']
    require(source['timeSignature'] == score['timeSignature'], 'Source and arrangement meters differ')
    length = 4 * source['timeSignature'][0] / source['timeSignature'][1]
    require(0 < length and 0 < audio['duration'] < math.inf
            and 0 < audio['tempo'] == source['tempo'] == score['tempo'] < math.inf
            and not any(s['tool'].startswith('tempo-') for p in (source, score)
                        for v in p['parts'] for s in v.get('symbols', [])), 'Expected one constant recording clock')
    meta = score['arrangement']
    source_bars = list(range(1, source['measures'] + 1))
    bars = meta.get('measureMap', source_bars)
    require(len(bars) == score['measures'] and all(type(b) is int and 1 <= b <= len(source_bars) for b in bars)
            and bars == sorted(set(bars)) and audio.get('alignedThroughBar', len(source_bars)) >= len(source_bars),
            'Need a complete increasing source bar map and a fully aligned source')
    require(meta['options'].get('transpose', 0) == 0, 'Compare untransposed exports')
    selected = [p for p in source['parts'] if p['id'] == meta['options']['leadPartId']]
    require(len(selected) == 1 and selected[0]['role'] == 'lead', 'No unique source melody')
    result = {'Source': list(events(selected[0], source_bars, length, audio))}
    for part in score['parts']:
        label = chair(part)
        require(label == 'Solo' or label not in result, 'Duplicate chair label: ' + label)
        result.setdefault(label, []).extend(events(part, bars, length, audio))
    choir = result.keys() - {'Source', 'Solo', 'VP'}
    require({'Solo', 'VP'} <= result.keys() and {k[0] for k in choir} == set('SATB'), 'Incomplete ensemble')
    return result


def pitched(notes):
    return [n for n in notes if n.midi is not None]


def foreground(reference, candidate):
    # Some reference arrangements move source notes between two singers.
    # A subset intersection alone would silently forgive missing hard notes.
    src = pitched(reference['Source'])
    ids = {n.key: n for n in src}
    main = [n for n in pitched(reference['Solo']) if n.key in ids]
    require(len(src) == len(ids) == len(main) > 0 and all(ids) and {n.key for n in main} == ids.keys()
            and all(n.midi == ids[n.key].midi and abs(n.start - ids[n.key].start) < 1e-6
                    and abs(n.end - ids[n.key].end) < 1e-6 for n in main),
            'Every pitched source ID must survive exactly once with unchanged pitch and timing in the reference')
    proposed = [n for n in pitched(candidate['Solo']) if n.task not in ('lead-response', 'countervoice', 'opening-call')]
    require(all(n.task in (None, 'recorded-lead') for n in proposed), 'Unknown lead role')
    return main, proposed


def counts(hits, ref, pred):
    return dict(matched=hits, reference=ref, predicted=pred, precision=hits/pred if pred else None,
                recall=hits/ref if ref else None, f1=2*hits/(ref+pred) if ref+pred else None)


def match(a, b, *, release=False, timing=False):
    def arrays(sequence):
        intervals = np.array([(n.start, n.end) for n in sequence])
        pitches = np.ones(len(sequence)) if timing else 440 * 2 ** ((np.array([n.midi for n in sequence])-69)/12)
        return intervals, pitches

    hits = 0
    if a and b:
        hits = len(mir_eval.transcription.match_notes(
            *arrays(a), *arrays(b), onset_tolerance=.05, pitch_tolerance=50, strict=False,
            offset_ratio=.2 if release else None, offset_min_tolerance=.05))
    return counts(hits, len(a), len(b))


def sounding(notes):
    # A doubled unison has two singers per frame; either voice alone covers half.
    return Counter((frame, n.midi) for n in notes for frame in range(round(100*n.start), round(100*n.end)))


def evaluate(ref, pred):
    r, p = pitched(ref), pitched(pred)
    x, y = sounding(r), sounding(p)
    return {'onset': match(r, p), 'release': match(r, p, release=True),
            'attacks': match(ref, pred, timing=True),
            'frames': counts((x & y).total(), x.total(), y.total())}


def pool(results):
    # Sum hits only after constraining the matches in each group.
    return {kind: counts(*(sum(row[kind][k] for row in results) for k in ('matched', 'reference', 'predicted')))
            for kind in results[0]}


def compare(reference, candidate):
    require(reference.keys() == candidate.keys(), 'Both ensembles need the same labelled chairs')
    line = foreground(reference, candidate)
    result = {label: evaluate(reference[label], candidate[label]) for label in reference}
    result['foreground'] = evaluate(*line)
    chairs = sorted(set(reference) - {'Solo', 'Source', 'VP'})

    def grouped(keys):
        return evaluate(*([n for k in keys for n in take[k]] for take in (reference, candidate)))

    by_section = {s: grouped([k for k in chairs if k.startswith(s)]) for s in 'SATB'}
    choir = {'pooled': grouped(chairs), 'bySection': pool(list(by_section.values())),
             'byChair': pool([result[k] for k in chairs])}
    return {'voices': result, 'sections': by_section, 'choir': choir}


def audit(reference: Path, candidate: Path):
    draft, proposed = read_bundle(candidate)
    ref, target = read_bundle(reference)
    require(target['recording'] == proposed['recording'], 'Different original recordings')
    require(target['bundle'] != proposed['bundle'], 'Cannot score the reference against itself')
    for bundle, workspace in ((target, ref), (proposed, draft)):
        audio = workspace['source']['originalAudio']
        bundle.update(tempo=audio['tempo'], offsetSeconds=audio['offsetSeconds'],
                      measures=workspace['arrangement']['measures'])
    return {'protocol': 'ensemble-agreement-1', 'mirEval': mir_eval.__version__,
            'onsetMs': 50, 'pitchCents': 50, 'offsetRatio': .2, 'minOffsetMs': 50, 'frameMs': 10,
            'reference': target, 'candidate': proposed, **compare(tracks(ref), tracks(draft))}


def check(report, limits):
    metrics = {'foregroundF1': report['voices']['foreground']['onset']['f1'],
               'sectionCoverage': report['choir']['bySection']['frames']['recall'],
               'vpStrokeF1': report['voices']['VP']['onset']['f1']}
    return {k: {'value': val, 'minimum': goal, 'passed': val is not None and val >= goal}
            for (k, val), goal in zip(metrics.items(), limits, strict=True)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--candidate', type=Path, required=True)
    parser.add_argument('--require', nargs=3, type=float, metavar=('SOLO_F1', 'SATB_COVERAGE', 'VP_F1'),
                        help='Fail if any indicated ratio is undefined or below its threshold (0–1)')
    args = parser.parse_args()
    if args.require and not all(0 <= x <= 1 for x in args.require):
        parser.error('Thresholds must be in [0, 1]')
    try:
        report = audit(args.reference, args.candidate)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ZeroDivisionError, OverflowError, BadZipFile) as exc:
        parser.error(f'Cannot compare these exports: {exc}')
    if args.require:
        report['checks'] = check(report, args.require)
    print(json.dumps(report, allow_nan=False, indent=2))
    return int(any(not v['passed'] for v in report.get('checks', {}).values()))


if __name__ == '__main__':
    raise SystemExit(main())
