#!/usr/bin/env python3
"""Replay frozen lead data; optional reference evaluation is a separate command."""
import argparse
from collections import Counter
from hashlib import sha256
import html
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.vocal_embellishment import VERSION, preview_onsets, review_scoops


def read_json(path):
    return json.loads(path.read_text())


def _json_value(value):
    if isinstance(value, np.generic):
        return value.item()
    raise TypeError(f'Cannot serialize {type(value).__name__}')


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False, default=_json_value) + '\n')


def print_json(value):
    print(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False, default=_json_value))


def arrays(path, *fields):
    with np.load(path, allow_pickle=False) as stored:
        return {key: stored[key] for key in fields}


def rms(audio):
    return float(np.sqrt(np.mean(np.square(audio), dtype=np.float64))) if len(audio) else 0.


def read_interval(path, start, end):
    with sf.SoundFile(path) as source:
        sr = source.samplerate
        sample = max(0, round(start * sr))
        source.seek(sample)
        return source.read(max(0, round(end * sr) - sample), dtype='float32', always_2d=True), sr


def ownership(job, windows):
    lead, backing = job / 'stem-lead.wav', job / 'stem-backing.wav'
    have_branches = lead.is_file() and backing.is_file()

    def classify(start, middle, end):
        for window in windows:
            if window['startSeconds'] <= start and end <= window['endSeconds']:
                return {'status': window['status'], 'evidence': window['provenance']}
        if not have_branches:
            return {'status': 'unknown', 'evidence': 'no paired separation or independently labeled interval'}
        pairs = [[rms(read_interval(path, lo, hi)[0]) for path in (lead, backing)]
                 for lo, hi in ((start, middle), (middle, end))]
        contrast = [round(float(20*np.log10((lead_rms + 1e-7) / (back_rms + 1e-7))), 2)
                    for lead_rms, back_rms in pairs]
        above_floor = all(pair[0] >= .001 for pair in pairs)
        return {'status': 'supported' if above_floor and min(contrast) >= 6. else 'unknown',
                'evidence': 'KARA2 lead/backing RMS proxy', 'contrastDb': contrast}
    return classify


def replay(args):
    if args.output.joinpath('receipts.json').exists():
        raise SystemExit('Replay output already exists. Keep the original run and use a new output path.')
    job = args.job
    project_file, raw_file = job / 'project.json', job / 'game/raw.json'
    evidence_file = job / 'game/score-evidence.json'
    project, raw = read_json(project_file), read_json(raw_file)
    lead = next(part for part in project['parts'] if part['role'] == 'lead')
    timing = read_json(evidence_file)['details']['timing']
    if [row['noteId'] for row in timing] != [note['id'] for note in lead['notes']]:
        raise ValueError('Accepted score notes and saved score timing do not match')
    grid = project['source']['analysis']['rhythm']
    grid = {key: grid[key] for key in ('bpm', 'offsetSeconds')}
    events = [dict(event, id=f'game-{index}') for index, event in enumerate(raw['events'])]
    spb = 60 / grid['bpm']
    contour_file = next(job / name for name in ('multi-source-models/vocals-fcpe.npz',
        'quality-models/vocals-fcpe.npz', 'game/vocals-fcpe.npz') if (job / name).is_file())
    contour = arrays(contour_file, 'time', 'f0', 'activation')
    boundary_file = job / 'game/syllable-boundary.npz'
    boundary = arrays(boundary_file, 'time', 'edge') if boundary_file.is_file() else None
    waveform, sr = sf.read(job / 'stem-vocals.wav', dtype='float32', always_2d=True)
    waveform = waveform.mean(axis=1)
    from server.singing_evidence import acoustic_evidence
    signal = acoustic_evidence(waveform, sr, contour_file)
    windows = read_json(args.ownership) if args.ownership else []
    if any(window['status'] not in ('supported', 'unknown', 'backing', 'chop') or not window['provenance']
           or window['startSeconds'] >= window['endSeconds'] for window in windows):
        raise ValueError('Give each ownership window ordered bounds, a supported status value, and provenance')
    checked = [project_file, raw_file, evidence_file, contour_file]
    if boundary is not None:
        checked.append(boundary_file)
    provenance = {str(path.relative_to(job)): sha256(path.read_bytes()).hexdigest() for path in checked}
    signals = dict(owns_span=ownership(job, windows), reattack_at=signal['attack'], boundary=boundary)
    if args.performance:
        notes = lead['notes']
        rows = preview_onsets(notes, timing, events, contour, **signals)
    else:
        notes, rows = review_scoops(lead['notes'], timing, events, contour, seconds_per_beat=spb, **signals)
    args.output.mkdir(parents=True, exist_ok=True)
    write_json(args.output / 'accepted-notes.json', lead['notes'])
    write_json(args.output / 'candidate-notes.json', notes)
    counts = {'actions': dict(Counter(row['action'] for row in rows)),
              'vetoes': dict(Counter(veto for row in rows for veto in row['vetoes'])),
              'ownership': dict(Counter(row.get('ownership', {}).get('status', 'unmapped') for row in rows))}
    version = 'within-note-scoop-1' if args.performance else VERSION
    result = {'version': version, 'sourceJob': str(job), 'hashes': provenance, 'grid': grid,
              'acceptedNotes': len(lead['notes']), 'candidateNotes': len(notes), 'counts': counts, 'pairs': rows}
    write_json(args.output / 'receipts.json', result)
    print_json({**counts, 'acceptedNotes': len(lead['notes']), 'candidateNotes': len(notes)})
    listening_project(args.output, job, lead['notes'], notes, rows, grid, args.listen_controls)
    if args.performance:
        compare_observed_pitch(args.output, job, rows)


def render_notes(path, notes, grid, lo, hi, gestures=()):
    sr, spb, origin = 24000, 60 / grid['bpm'], grid['offsetSeconds']
    audio = np.zeros(round((hi - lo)*sr), dtype=np.float64)
    curves = {gesture['scoreNoteId']: gesture for gesture in gestures}
    for note in notes:
        start = origin + note['start'] * spb
        end = start + note['duration'] * spb
        if start >= hi or end <= lo:
            continue
        begin, finish = max(0, round((start - lo)*sr)), min(len(audio), round((end - lo)*sr))
        t = np.arange(begin, finish) / sr + lo - start
        midi = np.full(len(t), note['midi'], dtype=float)
        if note['id'] in curves:
            curve = np.asarray(curves[note['id']]['curve'])
            midi = np.interp(t, curve[:, 0] - curve[0, 0], curve[:, 1], right=note['midi'])
        phase = np.cumsum(440 * 2**((midi - 69)/12)) * (2*np.pi/sr)
        gate = np.minimum(np.clip(t/.018, 0, 1), np.clip((end - start - t)/.04, 0, 1))
        audio[begin:finish] += .38 * gate * (np.sin(phase) + .22 * np.sin(2*phase) + .09*np.sin(3*phase))
    sf.write(path, audio, sr)



def compare_observed_pitch(output, job, rows):
    import librosa
    from scipy.signal import resample_poly
    from math import gcd

    details = []
    lead = job / 'stem-lead.wav'
    for row in rows if lead.is_file() else []:
        curve = np.asarray(row['curve'])
        lo = max(0., curve[0, 0] - .10)
        hi = curve[-1, 0] + .10
        audio, source_rate = read_interval(lead, lo, hi)
        sr, hop, frame = 22050, 110, 1024
        divisor = gcd(sr, source_rate)
        samples = resample_poly(audio.mean(axis=1), sr // divisor, source_rate // divisor)
        target = row['newNote']['midi']
        estimates, voiced, probabilities = librosa.pyin(samples,
            sr=sr, fmin=librosa.midi_to_hz(max(25, target - 10)), fmax=librosa.midi_to_hz(target + 10),
            frame_length=frame, hop_length=hop, fill_na=np.nan)
        differences = librosa.hz_to_midi(estimates)
        times = lo + np.arange(len(differences))*hop/sr
        mask = np.isfinite(differences) & voiced & (probabilities >= .05) & (times >= curve[0, 0]) & (times <= curve[-1, 0])
        x, y = times[mask], differences[mask]
        base = np.abs(y - target) * 100
        candidate = np.abs(y - np.interp(x, curve[:, 0], curve[:, 1])) * 100
        detail = {'scoreNoteId': row['scoreNoteId'], 'firstVoicedSeconds': float(curve[0, 0]),
                  'landingSeconds': float(curve[-1, 0]), 'independentFrames': int(mask.sum())}
        if len(base) >= 5:
            detail.update(oldMedianCents=round(float(np.median(base)), 2),
                          newMedianCents=round(float(np.median(candidate)), 2),
                          perFrame=[{'time': round(float(t), 5), 'observedMidi': round(float(pitch), 4),
                                     'oldErrorCents': round(float(a), 2), 'newErrorCents': round(float(b), 2)}
                                    for t, pitch, a, b in zip(x, y, base, candidate)])
            detail['improvementCents'] = round(detail['oldMedianCents'] - detail['newMedianCents'], 2)
        details.append(detail)
    qualified = [row['improvementCents'] for row in details if 'improvementCents' in row]
    improvement = round(float(np.median(qualified)), 2) if qualified else None
    unchanged = (output / 'accepted-notes.json').read_bytes() == (output / 'candidate-notes.json').read_bytes()
    report = {'pitchMeasurement': 'pYIN on saved KARA2 lead branch', 'evaluatedGestures': len(qualified),
              'renderedGestures': len(rows), 'scoreByteIdentical': unchanged, 'medianImprovementCents': improvement,
              'eligibleForEarReview': bool(improvement is not None and improvement >= 25 and unchanged),
              'details': details}
    write_json(output / 'performance-evaluation.json', report)
    print_json({key: value for key, value in report.items() if key != 'details'})

def write_excerpt_xml(path, notes, grid, lo, hi, active):
    """Plain lead-only excerpt. MusicXML supports a scoop articulation on the note."""
    div = 32
    spb, offset = 60 / grid['bpm'], grid['offsetSeconds']
    first = max(0, int(np.floor((lo - offset) / spb * div)))
    last = int(np.ceil((hi - offset) / spb * div))
    score = ET.Element('score-partwise', version='4.0')
    part_list = ET.SubElement(score, 'part-list')
    ET.SubElement(ET.SubElement(part_list, 'score-part', id='P1'), 'part-name').text = 'Lead excerpt'
    part = ET.SubElement(score, 'part', id='P1')
    measure = ET.SubElement(part, 'measure', number='1', implicit='yes')
    attrs = ET.SubElement(measure, 'attributes')
    ET.SubElement(attrs, 'divisions').text = str(div)
    ET.SubElement(measure, 'sound', tempo=str(grid['bpm']))
    time = first
    names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
    for note in notes:
        start = max(first, round(note['start']*div))
        end = min(last, round((note['start'] + note['duration'])*div))
        if end <= start:
            continue
        if time < start:
            rest = ET.SubElement(measure, 'note')
            ET.SubElement(rest, 'rest')
            ET.SubElement(rest, 'duration').text = str(start - time)
        elt = ET.SubElement(measure, 'note')
        pitch = ET.SubElement(elt, 'pitch')
        name = names[note['midi'] % 12]
        ET.SubElement(pitch, 'step').text = name[0]
        if len(name) == 2:
            ET.SubElement(pitch, 'alter').text = '1'
        ET.SubElement(pitch, 'octave').text = str(note['midi'] // 12 - 1)
        ET.SubElement(elt, 'duration').text = str(end - start)
        if note['id'] in active:
            articulation = 'scoop' if active[note['id']]['sourcePitches'][1] > active[note['id']]['sourcePitches'][0] else 'plop'
            ET.SubElement(ET.SubElement(ET.SubElement(elt, 'notations'), 'articulations'), articulation)
        time = end
    ET.indent(score)
    ET.ElementTree(score).write(path, encoding='utf-8', xml_declaration=True)


def listening_project(output, job, baseline, candidate, rows, grid, number_controls):
    marked = [row for row in rows if row['action'] != 'keep-A']
    chosen = marked[:]
    controls = [row for row in rows if row.get('ownership', {}).get('status') == 'supported' and row['action'] == 'keep-A']
    if not controls:
        controls = [row for row in rows if row.get('oldNotes') and row['action'] == 'keep-A']
    for key in ('stable-prefix', 'nearby-repeated-pitch', 'connected-short-run', 'phone-boundary', 'voice-ownership'):
        match = next((row for row in controls if key in row['vetoes'] and row not in chosen), None)
        if match is not None and len(chosen) - len(marked) < number_controls:
            chosen.append(match)
    articles = []
    index = []
    for i, row in enumerate(chosen, 1):
        slug = f'clip-{i:02}'
        lo, hi = max(0, row['startSeconds'] - 1.), row['endSeconds'] + 1.
        for label, name in (('original-mix', 'original.wav'), ('vocal-stem', 'stem-vocals.wav'),
                            ('lead-branch', 'stem-lead.wav')):
            path = job / name
            if path.is_file():
                audio, sr = read_interval(path, lo, hi)
                sf.write(output / f'{slug}-{label}.wav', audio, sr)
        render_notes(output / f'{slug}-A.wav', baseline, grid, lo, hi)
        render_notes(output / f'{slug}-B.wav', candidate, grid, lo, hi, marked)
        write_excerpt_xml(output / f'{slug}-A.musicxml', baseline, grid, lo, hi, {})
        write_excerpt_xml(output / f'{slug}-B.musicxml', candidate, grid, lo, hi,
                          {event['scoreNoteId']: event for event in marked})
        labels = {'original-mix': '原混音', 'vocal-stem': '总人声', 'lead-branch': '分离主唱',
                  'A': 'A 旧谱回放', 'B': 'B 试验回放'}
        players = ''.join(f'<label>{name}<audio controls preload="none" src="{slug}-{track}.wav"></audio></label>'
                          for track, name in labels.items() if (output / f'{slug}-{track}.wav').is_file())
        description = html.escape(' / '.join(row['vetoes']) or row['action'])
        articles.append(f'<section><h2>{row["startSeconds"]:.3f} 秒 · {row["sourcePitches"][0]} → '
                        f'{row["sourcePitches"][1]}</h2><p>{description}</p>{players}'
                        f'<p><a href="{slug}-A.musicxml">A 谱</a>　<a href="{slug}-B.musicxml">B 谱</a></p></section>')
        index.append({'clip': slug, 'clipStartSeconds': lo, 'clipEndSeconds': hi, **row})
    write_json(output / 'listening-index.json', index)
    source = ('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" '
              'content="width=device-width,initial-scale=1"><title>主唱滑音试听</title><style>'
              'body{font:16px Georgia,sans-serif;max-width:960px;margin:2rem auto;padding:1rem;color:#21241f}'
              'section{border-top:1px solid #b0b7a9;padding:1rem 0}label{display:inline-grid;margin:.4rem .9rem .4rem 0}'
              'audio{max-width:100%;margin-top:.5rem}</style><h1>主唱滑音试听</h1>'
              '<p>每组文件对齐同一段录音。A 和 B 用同一音色合成，B 用测得的音高曲线回放通过规则的滑音。</p>'
              + ''.join(articles) + '</html>')
    (output / 'listen.html').write_text(source)


def accept(args):
    # Reference inputs are only available in this acceptance subcommand.
    from server import score_eval as se
    output = args.run
    baseline = read_json(output / 'accepted-notes.json')
    candidate = read_json(output / 'candidate-notes.json')
    receipt = read_json(output / 'receipts.json')
    reference = se.load_reference_midi(args.reference, {'lead': [args.track]}, first_bar_beat=args.first_bar)
    a, b = {}, {}
    sections = [(int(lo), int(hi)) for lo, hi in (pair.split('-') for pair in args.sections)]
    for begin, end in sections:
        lo, hi = reference.bar_range(begin, end)
        a[f'{begin}-{end}'] = se.section_metrics(reference.notes['lead'], baseline, lo, hi, monophonic=True)
        b[f'{begin}-{end}'] = se.section_metrics(reference.notes['lead'], candidate, lo, hi, monophonic=True)
    keys = ('exact', 'near16', 'reattacksFound')
    whole = list(a)[-1]
    reference_notes = reference.notes['lead']
    dropped = set(note['id'] for note in baseline) - set(note['id'] for note in candidate)
    short_runs, run = set(), []
    for i, ref_note in enumerate(reference_notes):
        short = ref_note['duration'] <= .25 + 1e-6
        if run and (not short or abs(reference_notes[run[-1]]['start'] + reference_notes[run[-1]]['duration']
                                   - ref_note['start']) > .025):
            if len(run) >= 3:
                short_runs.update(run)
            run = []
        if short:
            run.append(i)
    if len(run) >= 3:
        short_runs.update(run)
    changed_reference_run = [baseline[j]['id'] for i, j in se._match(reference_notes, baseline, .01)
                             if i in short_runs and baseline[j]['id'] in dropped]
    edits = [row for row in receipt['pairs'] if row['action'] == 'replace-written-prefix']
    checks = {'atLeastOneWrittenEdit': bool(edits), 'wholeExactGain': b[whole]['exact'] > a[whole]['exact'],
              'protectedSections': all(b[section][key] >= a[section][key] for section in a for key in keys),
              'keptReferenceMatchedRunNotes': not changed_reference_run,
              'editsHaveOwnershipSupport': all(row['ownership']['status'] == 'supported' for row in edits)}
    report = {'inputReceiptSha256': sha256((output / 'receipts.json').read_bytes()).hexdigest(),
              'referenceSha256': sha256(args.reference.read_bytes()).hexdigest(),
              'baseline': a, 'candidate': b, 'checks': checks, 'referenceRunNotesDropped': changed_reference_run,
              'outcome': 'eligible-for-ear-review' if all(checks.values()) else 'research-only'}
    if (output / 'acceptance.json').is_file():
        raise SystemExit('Acceptance already exists for this replay')
    write_json(output / 'acceptance.json', report)
    print_json(report)


def control(args):
    import pretty_midi
    from server import score_eval as se
    run = args.run
    receipt = read_json(run / 'receipts.json')
    grid = receipt['grid']
    raw = read_json(Path(receipt['sourceJob']) / 'game/raw.json')
    raw_onsets = np.asarray([event['start'] for event in raw['events']])
    midi = pretty_midi.PrettyMIDI(str(args.reference))
    ref = [{'start': event.start, 'midi': event.pitch} for event in midi.instruments[args.track].notes]
    offsets = np.arange(-5, 15.001, .01)
    times = np.asarray([event['start'] for event in ref])
    offset = args.offset if args.offset is not None else max((float(np.exp(
        -(np.min(np.abs(times[:, None] + shift - raw_onsets[None, :]), axis=1)/.06)**2).sum()), shift)
        for shift in offsets)[1]
    ref = [dict(note, start=note['start'] + offset) for note in ref]
    result = {}
    for key, name in (('baseline', 'accepted-notes.json'), ('candidate', 'candidate-notes.json')):
        notes = [dict(note, start=grid['offsetSeconds'] + note['start']*60/grid['bpm']) for note in read_json(run / name)]
        result[key] = {'notes': len(notes), 'matchedWithin120Ms': len(se._match(ref, notes, .12))}
    result.update(referenceTrack=args.track, fixedComparisonSeconds=float(offset), referenceNotes=len(ref),
                  nondecrease=result['candidate']['matchedWithin120Ms'] >= result['baseline']['matchedWithin120Ms'],
                  cover=receipt['counts'])
    write_json(run / 'alignment-control.json', result)
    print_json(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    replay_cmd = commands.add_parser('replay')
    replay_cmd.add_argument('job', type=Path)
    replay_cmd.add_argument('output', type=Path)
    replay_cmd.add_argument('--ownership', type=Path)
    replay_cmd.add_argument('--performance', action='store_true')
    replay_cmd.add_argument('--listen-controls', type=int, default=5)
    replay_cmd.set_defaults(func=replay)
    accept_cmd = commands.add_parser('accept')
    accept_cmd.add_argument('run', type=Path)
    accept_cmd.add_argument('reference', type=Path)
    accept_cmd.add_argument('--track', type=int, default=0)
    accept_cmd.add_argument('--first-bar', type=float, required=True)
    accept_cmd.add_argument('--sections', nargs='+', required=True, metavar='FIRST-LAST')
    accept_cmd.set_defaults(func=accept)
    control_cmd = commands.add_parser('control')
    control_cmd.add_argument('run', type=Path)
    control_cmd.add_argument('reference', type=Path)
    control_cmd.add_argument('--track', type=int, default=0)
    control_cmd.add_argument('--offset', type=float)
    control_cmd.set_defaults(func=control)
    args = parser.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()
