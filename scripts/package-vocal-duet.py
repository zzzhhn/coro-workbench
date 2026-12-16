#!/usr/bin/env python3
"""Add two verified offline vocal staves to a new local Coro review bundle."""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.branch_score_review import _check_raw, _line
from server.separator_stems import file_sha256
from server.storage import read_json

spec = importlib.util.spec_from_file_location('duet_scores', Path(__file__).with_name('score-vocal-duet.py'))
scores = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scores)


def source_score(project):
    return [(p['id'], p['role'], p['notes']) for p in project['parts']]


def package(base, job, branches, notation, out):
    if out.exists() or out.suffix != '.coro':
        raise ValueError('Choose a new .coro file; the original workspace is never replaced')
    job, branches, notation = (p.resolve() for p in (job, branches, notation))
    if any(out.resolve().is_relative_to(p) for p in (job, branches, notation)):
        raise ValueError('Keep the output outside the preserved inference directories')
    project_path, receipt_path = job/'project.json', branches/'receipt.json'
    project, request = read_json(project_path), read_json(job/'request.json')
    receipt, score = read_json(receipt_path), read_json(notation/'result.json')
    upload = request['uploadSha256']
    if (not re.fullmatch(r'[a-f0-9]{64}', upload) or Path(request['input']).name != request['input']
            or file_sha256(job/request['input']) != upload or score.get('version') != 'anonymous-duet-scores-1'
            or score.get('projectSha256') != file_sha256(project_path) or score.get('receiptSha256') != file_sha256(receipt_path)
            or score.get('claimsSingerIdentity') is not False or score.get('lyricsUsed') is not False or score.get('steps') != 8):
        raise ValueError('The score pair is not bound to this exact upload and separator receipt')
    vocals = job/'stem-vocals.wav'
    paths = scores.checked_branches(branches, receipt, vocals)
    import soundfile as sf
    seconds = sf.info(vocals).duration
    analysis = project['source']['analysis']; formal = analysis['game']['inference']
    _check_raw(formal, vocals, receipt['inputSha256'], seconds, score['modelHashes'])
    if (analysis['leadEventAnchors']['uploadSha256'] != upload or score['timeSignature'] != project['timeSignature']
            or score['bpm'] != project['tempo'] or score['key'] != project['key'] or score['measures'] != project['measures']
            or score['offsetSeconds'] != project['originalAudio']['offsetSeconds'] or abs(score['seconds'] - seconds) > .001):
        raise ValueError('The written score and recording clocks do not match')
    pair = dict(version='anonymous-duet-review-1', uploadSha256=upload, sourceVocalSha256=receipt['inputSha256'],
                modelSha256=scores.probe.WEIGHTS, receiptSha256=score['receiptSha256'], bpm=score['bpm'],
                offsetSeconds=score['offsetSeconds'], key=score['key'], timeSignature=score['timeSignature'], durationSeconds=seconds)
    total = project['measures'] * project['timeSignature'][0] * 4 / project['timeSignature'][1]
    new_files = {}
    for side, path in paths.items():
        sub = notation/side; line = score['branches'][side]; expected = receipt['branches'][side]['sha256']
        raw_file = sub/'raw.json'; raw = read_json(raw_file); spelled = read_json(sub/'notation.json')
        _check_raw(raw, path, expected, seconds, score['modelHashes'])
        if (file_sha256(raw_file) != line['gameSha256'] or file_sha256(sub/'vocals-fcpe.npz') != line['fcpeSha256']
                or spelled['contourSha256'] != line['fcpeSha256'] or line['inputSha256'] != expected
                or _line(spelled['notes'], spelled['details']['timing'], '', total, seconds) != line['notes']
                or line['notation'] != spelled['details']['version'] or pair.get('notation', line['notation']) != line['notation']):
            raise ValueError('Detached stream, written events and timing evidence do not match')
        pair['notation'] = line['notation']; asset = f'assets/duet-{side}.wav'; data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Separated recording changed during packaging')
        new_files[asset] = data; pair[side] = {'sha256': expected, 'audioUrl': 'bundle:'+asset, 'notes': line['notes']}
    if pair['x']['sha256'] == pair['y']['sha256']:
        raise ValueError('Both proposed branches point to the same file')

    with ZipFile(base) as archive:
        entries = archive.infolist(); names = {e.filename for e in entries}
        if (base.stat().st_size > 300*1024**2 or len(entries) != len(names) or len(entries)+4 > 100
                or names & new_files.keys() or 'manifest.json' not in names or archive.getinfo('manifest.json').file_size > 30_000_000
                or sum(e.file_size for e in entries) + sum(map(len, new_files.values())) > 500*1024**2):
            raise ValueError('Unsupported, oversized or already enriched archive')
        manifest = json.loads(archive.read('manifest.json')); workspace = manifest['workspace']; source = workspace['source']
        sa = source['source']['analysis']; anchors = sa.get('leadEventAnchors', {})
        if (manifest.get('format') != 'coro-bundle' or manifest.get('version') != 1 or source['source']['kind'] != 'audio'
                or 'anonymousDuetReview' in sa or anchors != analysis['leadEventAnchors'] or source_score(source) != source_score(project)
                or any(source.get(k) != project.get(k) for k in ('key','tempo','timeSignature','measures','chords'))
                or any(source['originalAudio'].get(k) != project['originalAudio'].get(k) for k in ('tempo','offsetSeconds','duration'))):
            raise ValueError('Original bundle does not contain the matching source score and upload anchors')
        existing = {}
        for asset in manifest['assets']:
            name = asset['path']
            if name in existing or not re.fullmatch(r'assets/[a-z0-9-]+\.(?:wav|bin|png|jpg)', name):
                raise ValueError('Invalid asset name in original bundle')
            data = archive.read(name)
            if len(data) != asset['bytes'] or hashlib.sha256(data).hexdigest() != asset.get('sha256'):
                raise ValueError('Original asset is missing a matching fingerprint')
            existing[name] = data
        if names != set(existing) | {'manifest.json'}:
            raise ValueError('Unexpected files in original bundle')
    # An older listening bundle may have used an AAC proxy in both original-audio slots.
    # Bind the new review to the actual upload and decoded timeline, not the proxy filename.
    original_name, file_name = 'assets/duet-source.wav', 'assets/duet-upload.bin'
    if {original_name, file_name} & set(existing):
        raise ValueError('Reserved source assets already exist')
    original_path=job/'original.wav'
    if abs(sf.info(original_path).duration-project['originalAudio']['duration']) > .001:
        raise ValueError('Original audio has the wrong recording clock')
    new_files[original_name]=original_path.read_bytes(); new_files[file_name]=(job/request['input']).read_bytes()
    pair['originalAudioSha256']=hashlib.sha256(new_files[original_name]).hexdigest()
    if hashlib.sha256(new_files[file_name]).hexdigest()!=upload:
        raise ValueError('Upload bytes changed while preparing the new bundle')
    source['originalAudio'].update(url='bundle:'+original_name,fileUrl='bundle:'+file_name)
    for name, mime, sig in [(original_name,'audio/wav',pair['originalAudioSha256']),(file_name,'application/octet-stream',upload)]:
        manifest['assets'].append({'path':name,'type':mime,'bytes':len(new_files[name]),'sha256':sig})
    sa['anonymousDuetReview'] = pair
    workspace['active'] = 'source'
    for side in ('x','y'):
        name = pair[side]['audioUrl'][7:]
        manifest['assets'].append({'path': name, 'type': 'audio/wav', 'bytes': len(new_files[name]), 'sha256': pair[side]['sha256']})
    encoded = json.dumps(manifest, ensure_ascii=False, allow_nan=False, separators=(',',':')).encode()
    files = {**existing, **new_files, 'manifest.json': encoded}
    if len(files)>100 or len(encoded)>30_000_000 or sum(map(len,files.values()))>500*1024**2:
        raise ValueError('Enriched workspace exceeds supported size')
    with NamedTemporaryFile(dir=out.parent, suffix='.tmp') as temp:
        with ZipFile(temp, 'w', compression=ZIP_DEFLATED, compresslevel=1) as result:
            for name, data in files.items():
                result.writestr(name, data)
        temp.flush()
        if temp.tell()>300*1024**2:
            raise ValueError('Enriched .coro exceeds the workbench limit')
        os.link(temp.name,out)  # Publish only a complete, new bundle.
    return file_sha256(out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('base','job','branches','notation','out'):
        parser.add_argument(name, type=Path)
    args=parser.parse_args(); print(package(args.base,args.job,args.branches,args.notation,args.out))
