"""Build an immutable loopback listening pack for a preregistered lead-input comparison.

    python3 scripts/solo-phrase-listen.py FREEZE.json PRIVATE_KEY.json JOBS RENDERS NEW_DIR

RENDERS/<song>/{A,B} contains a --solo-only sampler render and its audio.json.
The key and inference artifacts are not copied into the listening pack.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def digest(path):
    with path.open('rb') as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def ff(args):
    return subprocess.run(['ffmpeg', '-hide_banner', '-nostdin', *map(str, args)], check=True,
                          capture_output=True, text=True).stderr


def measure(path):
    log = ff(['-i', path, '-af', 'loudnorm=I=-23:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'])
    report = json.loads(log[log.rindex('{'):log.rindex('}') + 1]); return float(report['input_i']), float(report['input_tp'])


def solo_file(folder):
    meta = json.loads((folder / 'audio.json').read_bytes())
    [track] = [f for f in meta['files'] if f['name'] == 'solo']
    if track['file'] != 'solo.m4a' or len(track['partIds']) != 1 or digest(folder / 'solo.m4a') != track['SHA256']:
        raise ValueError('Missing, changed or mixed Solo render')
    return folder / 'solo.m4a'


def frames(seconds):
    return int(round(seconds * 44100))


def render_input(source):
    """Give both arms identical playback settings, retaining ties, rests and attack velocities."""
    [lead] = [p for p in source['parts'] if p['role'] == 'lead']
    solo = dict(id='solo', role='lead', instrument='choir_aahs', program=52, name='Solo', shortName='Solo',
                volume=.92, pan=0, muted=False, solo=False, clef='treble', color='#c47758', notes=lead['notes'])
    return {k:source[k] for k in ('version','id','title','tempo','timeSignature','measures','key','createdAt','updatedAt')} | {
        'composer':'', 'parts':[solo], 'chords':[], 'source':{'kind':'manual','warnings':[]}}


def render_sources(freeze_path, jobs, name, info):
    job=(jobs / info['jobId']).resolve()
    if job.parent != jobs.resolve() or digest(job/'project.json') != info['baselineSha256']['project.json']:
        raise ValueError('Invalid source job or score digest')
    dest=freeze_path.parent / name / 'B'; receipt=json.loads((dest/'receipt.json').read_bytes())
    if (receipt['status']!='complete' or receipt['freeze']['sha256']!=digest(freeze_path)
            or receipt['outputs']['project.json'] != digest(dest/'project.json')):
        raise ValueError('Candidate does not belong to this freeze')
    return {k:json.loads(file.read_bytes()) for k,file in [('A',job/'project.json'),('B',dest/'project.json')]}


def prepare(freeze_path, jobs, renders):
    freeze=json.loads(freeze_path.read_bytes()); renders.mkdir(parents=True,exist_ok=False)
    for name,info in freeze['songs'].items():
        checked_name(name)
        for arm,score in render_sources(freeze_path,jobs,name,info).items():
            folder=renders/name/arm; folder.mkdir(parents=True)
            (folder/'arrangement.json').write_text(json.dumps(render_input(score),ensure_ascii=False))


def make_clip(source, start, count, dest):
    # Decode from time zero (including AAC priming), then trim in samples. Keep rests at either edge.
    offset = frames(start)
    chain = f'aresample=44100,atrim=start_sample={max(0, offset)}:end_sample={offset + count},asetpts=PTS-STARTPTS'
    if offset < 0:
        chain += f',adelay={-offset}S:all=1'
    ff(['-v','error','-i',source,'-af',chain + f',apad,atrim=end_sample={count}', '-ar','44100','-ac','2','-c:a','pcm_s24le',dest])


def checked_name(value):
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,64}', value):
        raise ValueError('Unsafe comparison ID')
    return value


def build(freeze_path, key_path, jobs, renders, out):
    freeze = json.loads(freeze_path.read_bytes()); key = json.loads(key_path.read_bytes())
    if freeze['mappingSha256'] != digest(key_path) or out.exists():
        raise ValueError('Mapping does not match freeze, or output exists')
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent, prefix='.stage-') as staging:
        stage = Path(staging); pack = stage / 'pack'; pack.mkdir(); rows = []
        for name, song in freeze['songs'].items():
            checked_name(name); job = jobs / song['jobId']
            if not re.fullmatch(r'[a-f0-9]{32}', song['jobId']): raise ValueError('Invalid source job')
            for f,h in song['baselineSha256'].items():
                path=(job / f).resolve()
                if not path.is_relative_to(job.resolve()) or digest(path) != h: raise ValueError('Frozen source changed')
            proj = json.loads((job / 'project.json').read_bytes()); title = proj['title']
            variants = {}
            for arm,source in render_sources(freeze_path, jobs, name, song).items():
                folder=renders/name/arm; render=folder/'arrangement.json'; meta=json.loads((folder/'audio.json').read_bytes())
                if meta['arrangementSHA256']!=digest(render) or json.loads(render.read_bytes())!=render_input(source):
                    raise ValueError('Solo render does not correspond to the frozen treatment')
                variants[arm]=solo_file(folder)
            previous_end = -1
            for w in sorted(song['windows'], key=lambda w: w['startBeat']):
                if w['startBeat'] < previous_end or w['endBeat'] <= w['startBeat']: raise ValueError('Overlapping windows')
                previous_end = w['endBeat']
            for w in song['windows']:
                wid = checked_name(w['id']); order = key[wid]
                if set(order) != {'X','Y'} or set(order.values()) != {'A','B'}: raise ValueError('Invalid blind mapping')
                def times(beat):
                    sec = beat * 60 / proj['tempo']; return sec, sec + proj['originalAudio']['offsetSeconds']
                for beat, sc, rec in [('startBeat','scoreStart','originalStart'), ('endBeat','scoreEnd','originalEnd')]:
                    s,t = times(w[beat]);
                    if max(abs(w[sc]-s), abs(w[rec]-t)) > 1/44100: raise ValueError('Window and source clocks disagree')
                count = frames(w['scoreEnd']-w['scoreStart']); clips={}; levels={}; temp={}
                for label,f,start in [('original',job/'original.wav',w['originalStart']), ('lead',job/'stem-lead.wav',w['originalStart']),
                                       ('X',variants[order['X']],w['scoreStart']), ('Y',variants[order['Y']],w['scoreStart'])]:
                    raw = stage / f'{wid}-{label}.wav'; make_clip(f,start,count,raw); temp[label]=raw; levels[label]=measure(raw)
                # Use one attainable target, rather than limiting one variant harder than the other.
                usable = [(l,p) for l,p in levels.values() if math.isfinite(l) and math.isfinite(p)]
                target = min([-23.] + [l - p - 2.0 for l,p in usable])
                for label,(l,p) in levels.items():
                    silent = not math.isfinite(l)
                    if silent and p > -70: raise ValueError('Ungated but audible clip, inspect before publication')
                    dest = pack / f'{wid}-{label}.wav'; gain = 0 if silent else target-l
                    ff(['-v','error','-i',temp[label],'-af',f'volume={gain:.6f}dB','-c:a','pcm_s16le',dest]); final_l,final_p=measure(dest)
                    if not silent and (not math.isfinite(final_l) or abs(final_l-target)>.3 or final_p > -1.5): raise ValueError('Unmatched loudness')
                    clips[label]={'file':dest.name,'silent':silent,'lufs':None if silent else final_l}
                rows.append({'id':wid,'song':title,'first':w['first'],'last':w['last'],'seconds':count/44100,'clips':clips})
        if len(rows) != len(key) or len({w['id'] for w in rows})!=len(rows): raise ValueError('Window set mismatch')
        (pack/'trials.json').write_text(json.dumps({'freeze':digest(freeze_path),'windows':rows},ensure_ascii=False,indent=2))
        shutil.copyfile(Path(__file__).with_name('solo-phrase-listen.html'),pack/'index.html'); pack.rename(out)


if __name__=='__main__':
    import sys
    if sys.argv[1:2]==['prepare']:
        ap=argparse.ArgumentParser(description='Prepare matched one-voice RENDERS/<song>/<arm>/arrangement.json inputs')
        for arg in ('freeze','jobs','renders'): ap.add_argument(arg,type=Path)
        a=ap.parse_args(sys.argv[2:]);prepare(a.freeze,a.jobs,a.renders);sys.exit()
    ap=argparse.ArgumentParser(description=__doc__)
    for arg in ('freeze','key','jobs','renders','out'): ap.add_argument(arg,type=Path)
    a=ap.parse_args(); build(a.freeze,a.key,a.jobs,a.renders,a.out)
