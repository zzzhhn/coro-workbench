#!/usr/bin/env python3
"""Replay dry GAME gates with automatic F0, then separately compare A1/A2."""
import argparse
from collections import Counter
from hashlib import sha256
from pathlib import Path
import html
import json
import sys

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.discrete_vocal_turns import VERSION, suggest_turns


def load(path):
    return json.loads(path.read_text())


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n')


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def independent_attack(wave, sr):
    def rms(start, end):
        span = wave[max(0, round(start*sr)):max(0, round(end*sr))]
        return float(np.sqrt(np.mean(span*span))) if len(span) else 0.

    def detect(at):
        before = rms(at - .045, at - .015)
        edge = rms(at - .012, at + .012)
        after = rms(at + .015, at + .045)
        return edge <= .45*max(before, after) or after >= 2.*max(before, 1e-6)

    return detect


def infer(args):
    output = args.out / 'predictions.json'
    if output.exists():
        raise SystemExit('Use a new output folder to retain the frozen predictions.')
    records = {}
    for split, protocol_name, key in (('pilot', 'vocadito-protocol.json', 'pilotIds'),
            ('holdout', 'vocadito-holdout-protocol.json', 'evaluationIds')):
        protocol_file = args.root / 'evidence/phase4' / protocol_name
        ids = load(protocol_file)[key]
        cache = args.root / f'data/phase4/vocadito-{split}/fcpe'
        manifest = load(cache / 'manifest.json')
        manifest_by_id = {row['id']: row for row in manifest['rows']}
        assert set(ids) == set(manifest_by_id)
        for identifier in ids:
            assert identifier not in records
            audio = args.root / f'data/benchmarks/vocadito/Audio/vocadito_{identifier}.wav'
            game = args.dry / f'{identifier}.json'
            contour_file = cache / identifier / 'contour.npz'
            raw = load(game)
            metadata = manifest_by_id[identifier]
            assert raw['model'] == 'medium' and raw['steps'] == 8 and raw['thresholds'] == [.2, .2]
            assert not raw['referenceUsed']
            assert digest(audio) == raw['sourceSha256'] == metadata['audioSha256']
            assert digest(contour_file) == metadata['contourSha256']
            with np.load(contour_file, allow_pickle=False) as stored:
                contour = {field: stored[field] for field in ('time', 'f0', 'activation')}
            wave, sr = sf.read(audio, dtype='float32', always_2d=True)
            events = [dict(event, id=f'game-{index}') for index, event in enumerate(raw['events'])]
            after, edits = suggest_turns(events, contour, independent_attack(wave.mean(axis=1), sr))
            records[identifier] = {'split': split, 'audio': str(audio), 'audioSha256': raw['sourceSha256'],
                'contourSha256': metadata['contourSha256'], 'gameSha256': digest(game),
                'protocolSha256': digest(protocol_file), 'before': events, 'after': after, 'edits': edits}
    args.out.mkdir(parents=True, exist_ok=True)
    save(output, {'version': VERSION, 'detectorSha256': digest(Path(sys.modules[suggest_turns.__module__].__file__)),
                  'records': records})
    for split in ('pilot', 'holdout'):
        counts = Counter(edit['kind'] for row in records.values() if row['split'] == split for edit in row['edits'])
        print(split, dict(counts))


def notes(events):
    return np.asarray([[row['start'], row['end'], 440*2**((row['midi']-69)/12)] for row in events]).reshape(-1, 3)


def metrics(reference, predicted, evaluate_note):
    metrics = {}
    repeats = {i for i in range(1, len(reference)) if abs(1200*np.log2(reference[i, 2]/reference[i-1, 2])) <= 50.
               and reference[i, 0] - reference[i-1, 1] <= .12}
    for key, require_offset in (('onsetPitch', False), ('onsetOffsetPitch', True)):
        scores = evaluate_note(reference, predicted, require_offset=require_offset)
        pairs = scores.pop('matchedPairs')
        scores['matchedRepeatOnsets'] = len({i for i, _ in pairs} & repeats)
        metrics[key] = scores
    return metrics


def compare_annotations(args):
    from server.vocal_groundtruth import load_reference_f0, load_reference_notes, match_notes, note_metrics

    prediction = args.out / 'predictions.json'
    evaluation = args.out / 'evaluation.json'
    if evaluation.exists():
        raise SystemExit('This prediction has already been evaluated.')
    records = load(prediction)['records']
    results, across, examples = {}, {}, []
    for identifier, record in records.items():
        annotation_dir = args.root / 'data/benchmarks/vocadito/Annotations'
        pitch_time, pitch_hz = load_reference_f0(annotation_dir / f'F0/vocadito_{identifier}_f0.csv')
        pitch_midi = 69 + 12*np.log2(np.maximum(pitch_hz, 1)/440)
        reference = {a: load_reference_notes(annotation_dir / f'Notes/vocadito_{identifier}_notes{a}.csv')
                     for a in ('A1', 'A2')}
        measures = {annotator: {variant: metrics(ref, notes(record[variant]), note_metrics)
                    for variant in ('before', 'after')} for annotator, ref in reference.items()}
        for annotator, variants in measures.items():
            for variant, with_offsets in variants.items():
                for mode, data in with_offsets.items():
                    totals = across.setdefault(record['split'], {}).setdefault(annotator, {}).setdefault(
                        variant, {}).setdefault(mode, Counter())
                    for field in ('matchedNotes', 'estimatedNotes', 'referenceNotes', 'matchedRepeatOnsets'):
                        totals[field] += data[field]
        for edit in record['edits']:
            start, end = edit['before']['start'], edit['before']['end']
            result = {'record': identifier, 'split': record['split'], **edit, 'annotators': {}}
            for annotator, ref in reference.items():
                local = ref[(ref[:, 0] >= start - .05) & (ref[:, 0] < end - .01)]
                match = match_notes(local, notes(edit['after']), require_offset=False)
                full = len(match) == len(edit['after'])
                result['annotators'][annotator] = {'allProposedOnsets': full,
                    'matches': [j for _, j in match], 'referenceNotes': local.tolist()}
            result['jointNoteSupport'] = all(row['allProposedOnsets'] for row in result['annotators'].values())
            reports = []
            for plateau in edit['plateaus']:
                window = (pitch_time >= plateau['start']) & (pitch_time < plateau['end'])
                support = (pitch_hz[window] > 0) & (np.abs(pitch_midi[window] - plateau['midi']) <= .5)
                runs = np.split(support, np.flatnonzero(~support) + 1) if len(support) else []
                stable = max((int(run.sum()) for run in runs), default=0)
                reports.append({'midi': plateau['midi'], 'windowFrames': int(window.sum()),
                                'matchingFrames': int(support.sum()), 'maxConsecutiveMatchingFrames': stable})
            result['humanF0Plateaus'] = reports
            examples.append(result)
        results[identifier] = {'split': record['split'], 'editCount': len(record['edits']), 'metrics': measures}
    for split in across.values():
        for variants in split.values():
            for modes in variants.values():
                for metric in modes.values():
                    metric['microF1'] = 2 * metric['matchedNotes'] / (metric['estimatedNotes'] + metric['referenceNotes'])
    holdout = across['holdout']
    paired = [row for row in examples if row['jointNoteSupport'] and row['split'] == 'holdout']
    checks = {'bothAnnotatorsGainMatchedNotesAndF1': all(
              row['after'][mode]['matchedNotes'] > row['before'][mode]['matchedNotes']
              and row['after'][mode]['microF1'] > row['before'][mode]['microF1']
              for row in holdout.values() for mode in row['before']),
              'matchedRepeatsDoNotRegress': all(row['after']['onsetPitch']['matchedRepeatOnsets'] >=
                                               row['before']['onsetPitch']['matchedRepeatOnsets'] for row in holdout.values()),
              'atLeastOneJointHoldoutMotif': bool(paired)}
    report = {'predictionSha256': digest(prediction), 'checks': checks, 'pass': all(checks.values()),
              'aggregate': across, 'records': results, 'examples': examples}
    save(evaluation, report)
    render_page(args.out, records, examples)
    for split in across:
        print(split, across[split])
    print(checks)


def render_notes(events, lo, hi):
    sr = 24000
    rendered = np.zeros(round((hi-lo)*sr))
    for event in events:
        if event['end'] <= lo or event['start'] >= hi:
            continue
        begin = max(0, round((event['start']-lo)*sr))
        finish = min(len(rendered), round((event['end']-lo)*sr))
        t = np.arange(begin, finish)/sr + lo - event['start']
        fade = np.minimum(np.clip(t/.012, 0, 1), np.clip((event['end']-event['start']-t)/.019, 0, 1))
        phase = 2*np.pi*440*2**((event['midi']-69)/12)*t
        rendered[begin:finish] += .4*fade*(np.sin(phase) + .2*np.sin(2*phase))
    return rendered, sr


def render_page(out, records, examples):
    panels = []
    for index, row in enumerate(sorted(examples, key=lambda item: (not item['jointNoteSupport'],
                                                                    item['split'] != 'holdout')), 1):
        record = records[row['record']]
        slug = f'clip-{index:02}'
        with sf.SoundFile(record['audio']) as original:
            lo = max(0., row['before']['start'] - .65)
            hi = min(original.frames / original.samplerate, row['before']['end'] + .65)
            original.seek(round(lo*original.samplerate))
            source = original.read(round((hi-lo)*original.samplerate), always_2d=True)
            sf.write(out/f'{slug}-source.wav', source, original.samplerate)
        for variant in ('before', 'after'):
            wave, rate = render_notes(record[variant], lo, hi)
            sf.write(out/f'{slug}-{variant}.wav', wave, rate)
        pitches = ' → '.join(str(note['midi']) for note in row['after'])
        match = ', '.join(f"{a} {len(v['matches'])}/{len(row['after'])}" for a, v in row['annotators'].items())
        players = ''.join(f'<label>{name}<audio controls preload="none" src="{slug}-{variant}.wav"></audio></label>'
                          for variant, name in (('source', '干唱录音'), ('before', 'A 原识别'), ('after', 'B 候选分段')))
        panels.append(f'<section><h2>录音 {html.escape(row["record"])} · {row["before"]["start"]:.3f} 秒</h2>'
                      f'<p>MIDI 音高 {pitches} · {match}</p>{players}</section>')
    (out/'listen.html').write_text('<!doctype html><html lang="zh"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>主唱离散转音试听</title>'
        '<style>body{font:16px Georgia,sans-serif;max-width:60rem;margin:2rem auto;padding:1rem;color:#21241f}'
        'section{border-top:1px solid #9da999;margin:1rem 0}label{display:inline-grid;margin:.4rem .9rem .4rem 0}'
        'audio{max-width:100%;margin-top:.4rem}</style><h1>主唱离散转音试听</h1>'
        '<p>A1 和 A2 分别显示两位标注员匹配的音符起点数。录音与两版合成回放使用相同时间窗口。</p>'
        + ''.join(panels) + '</html>')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('infer', 'evaluate'))
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--dry', type=Path)
    args = parser.parse_args()
    if args.command == 'infer':
        if args.dry is None:
            parser.error('infer requires --dry')
        infer(args)
    else:
        compare_annotations(args)


if __name__ == '__main__':
    main()
