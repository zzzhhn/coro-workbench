"""Offline dense refrain experiment, never part of a normal upload.

python -m scripts.rehearse_repeated_line --job data/<id> --bundle first.coro --out NEW_DIR
The experiment changes only the Solo in a copy. No score reference is an input.
"""
import argparse
import copy
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

from scripts.lead_answer_trial import _portable_analysis, _read
from server.analysis_lock import hold
from server.lead_phrase_review import _envelope, mixed_vocal_contour
from server.refrain import VERSION, _blocks, _dominant, _overlap, _passages, _rows, _splice


def candidates(blocks):
    """Look backwards from a clear foreground entry, not just a repeated pedal."""
    if not _passages(blocks):
        return
    for bar, entry in blocks.items():
        following = blocks.get(bar+1)
        if (len(entry['fg']) < 4 or len(entry['line']) < 6 or not following
                or len(following['fg']) < 3 or following['ratio'] < .55):
            continue
        support = []
        for i in reversed(range(bar)):
            group = blocks.get(i)
            if not group or not _dominant(group) or len(group['line']) < 6 or len(group['fg']) > 1:
                break
            beats = [r['note']['start'] for r in group['line']]
            if beats[-1]-beats[0] < 3 or len({round(t % 4 * 2) for t in beats}) < 6:
                break
            matches = sum(b in entry['fg'] for _, b, _ in _overlap(group, entry))
            if matches < 3:
                break
            support.append(matches)
        if len(support) >= 4 and support[0] >= 4:
            yield bar-len(support), bar


def proposal(blocks, printed, protected, intervals=()):
    for begin, end in candidates(blocks):
        # A pickup may already cross the first bar. Try a later whole bar,
        # never crop either performance just to make the splice fit.
        for start in range(begin, end-3):
            line = [r for index in range(start, end) for r in blocks[index]['line']]
            if any(row['startBeat'] < line[-1]['stop'] and row['endBeat'] > line[0]['note']['start']
                   for row in intervals):
                continue
            out = _splice(printed, line)
            if not out or any(r['note']['id'] in protected for r in line+out[1]):
                continue
            return [r['note'] for r in out[0]], dict(
                startSeconds=line[0]['start'], endSeconds=line[-1]['end'],
                witnessSeconds=blocks[end]['line'][0]['start'], displaced=out[1], selected=line)
    return None


def detect(job, source, draft):
    analysis = source['source']['analysis']
    intervals = analysis.get('leadOwnership', {}).get('intervals', [])
    meta = draft['arrangement']
    if (source['timeSignature'] != [4, 4] or draft['tempo'] != source['tempo']
            or draft['timeSignature'] != source['timeSignature'] or draft['measures'] != source['measures']
            or meta.get('revision') != 1 or meta.get('locks') or meta['options'].get('transpose')
            or meta.get('measureMap') != list(range(1, source['measures']+1))
            or any(n.get('origin') == 'manual' for part in draft['parts'] for n in part['notes'])
            or analysis.get('confirmedBranchPhrases')
            or any(i['reason'] == 'listener-rejected' for i in intervals)):
        return None
    held = {key for i in intervals for key in i['noteIds']}
    track = next(p for p in source['parts'] if p['id'] == 'game-vocals')
    solo, = [p for p in draft['parts'] if p['role'] == 'lead']
    if solo['notes'] != [n for n in track['notes'] if n['id'] not in held]:
        return None
    evidence = _read(job/'quality-evidence.json')
    path = evidence.get('foregroundPath', {})
    if not any(c['method'] == VERSION for c in path.get('refrainSwitches', [])):
        return None
    mixed = _rows((path['mixedNotesBefore'], evidence['mixedSingingScore']['details']['timing']))
    clocks = evidence['game']['details']['timing']
    printed = _rows((solo['notes'], [c for c in clocks if c['noteId'] not in held]))
    alt = _read(job/'branch-scores/notation.json')
    isolated = _rows((alt['notes'], alt['details']['timing']))
    contour = mixed_vocal_contour(job)
    envelopes = [_envelope(job/file) for file in ('stem-lead.wav', 'stem-vocals.wav', 'analysis.wav')]
    if not all((mixed, printed, isolated, contour)) or not all(x and x[1] == .01 for x in envelopes):
        return None
    blocks = _blocks(mixed, isolated, _read(job/'backing/raw.json')['events'], contour,
                     *(x[0] for x in envelopes), 60/source['tempo'])
    protected = held | {e['noteId'] for e in path['phraseRecovery']['events']}
    return proposal(blocks, printed, protected, intervals)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('job', 'bundle', 'out'):
        parser.add_argument('--'+key, type=Path, required=True)
    args = parser.parse_args()
    source = _read(args.job/'project.json')
    upload = _read(args.job/'request.json')['uploadSha256']
    with ZipFile(args.bundle) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        workspace = manifest['workspace']
        saved = workspace['source']
        if (workspace.get('comparison') or _portable_analysis(saved) != _portable_analysis(source)
                or any(saved[k] != source[k] for k in ('id', 'tempo', 'timeSignature', 'measures', 'chords'))
                or [p['notes'] for p in saved['parts']] != [p['notes'] for p in source['parts']]
                or not any(a['sha256'] == upload == hashlib.sha256(archive.read(a['path'])).hexdigest()
                           for a in manifest['assets'])):
            parser.error('Expected the matching, unedited first export and original audio')
        with hold():
            result = detect(args.job, source, workspace['arrangement'])
        args.out.mkdir(mode=0o700)
        report = dict(written=bool(result), referenceNotesUsed=False, change=result[1] if result else None)
        (args.out/'report.json').write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')
        if result:
            workspace['comparison'] = workspace['arrangement']
            draft = workspace['arrangement'] = copy.deepcopy(workspace['arrangement'])
            solo, = [p for p in draft['parts'] if p['role'] == 'lead']
            solo['notes'] = result[0]
            draft['title'] += ' · 同音接唱实验（非默认）'
            draft['source']['warnings'].append('只试换接唱段 Solo，源谱、其他声部与报告保留原稿。')
            with ZipFile(args.out/'trial.coro', 'x') as target:
                for name in archive.namelist():
                    target.writestr(name, json.dumps(manifest) if name == 'manifest.json' else archive.read(name))
        print('Local trial written' if result else 'No supported change')


if __name__ == '__main__':
    main()
