import hashlib
import importlib.util
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pytest
import soundfile as sf

from server.separator_stems import file_sha256

spec = importlib.util.spec_from_file_location('pack_duet', Path(__file__).resolve().parents[1]/'scripts/package-vocal-duet.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def write(p, data):
    p.write_text(json.dumps(data))


def fixture(root):
    job, waves, notes = [root/s for s in ('job','branches','notation')]
    for p in (job,waves,notes): p.mkdir()
    v = job/'stem-vocals.wav'; sf.write(v,np.arange(44100)/90000,44100)
    upload = job/'source.wav'; upload.write_bytes(v.read_bytes()); (job/'original.wav').write_bytes(v.read_bytes()); sig = file_sha256(v)
    write(job/'request.json',{'input':upload.name,'uploadSha256':sig})
    weights={k+'.onnx':'f'*64 for k in ('encoder','estimator','segmenter','dur2bd','bd2dur')}
    raw={'sourceAudio':str(v),'sourceSha256':sig,'steps':8,'thresholds':[.2,.2],'model':'medium','language':'zh',
         'referenceUsed':False,'startSeconds':0,'seconds':1.,'modelHashes':weights}
    part={'id':'game-vocals','role':'lead','notes':[]}; anchor={'version':'lead-event-anchors-1','partId':part['id'],'uploadSha256':sig,'notes':[]}
    p={'parts':[part],'originalAudio':{'tempo':120.,'offsetSeconds':0,'duration':1},'key':'C','tempo':120.,'measures':1,
       'chords':[],'timeSignature':[4,4],'source':{'kind':'audio','analysis':{'leadEventAnchors':anchor,'game':{'inference':raw}}}}
    write(job/'project.json',p)
    result={'version':'anonymous-duet-scores-1','projectSha256':file_sha256(job/'project.json'),'steps':8,'claimsSingerIdentity':False,
            'lyricsUsed':False,'timeSignature':[4,4],'offsetSeconds':0,'seconds':1,'bpm':120.,'measures':1,'key':'C','modelHashes':weights,'branches':{}}
    probe=module.scores.probe
    receipt={'version':'anonymous-duet-probe-1','singlePass':True,'claimsSingerIdentity':False,'weightsSha256':probe.WEIGHTS,
             'settingsSha256':probe.SETTINGS,'inputSha256':sig,'startFrame':0,'endFrame':44100,'inputSampleRate':44100,
             'framesPerBranch':24000,'outputSampleRate':24000,'branches':{}}
    for ix,s in enumerate('xy'):
        fp=waves/f'branch-{s}.wav';sf.write(fp,np.full(24000,.1+ix/3),24000,subtype='FLOAT');h=file_sha256(fp)
        receipt['branches'][s]={'file':fp.name,'sha256':h};sub=notes/s;sub.mkdir();write(sub/'raw.json',{**raw,'sourceAudio':str(fp),'sourceSha256':h})
        np.savez(sub/'vocals-fcpe.npz',time=[0.],f0=[200.],activation=[.8]);ch=file_sha256(sub/'vocals-fcpe.npz')
        event={'id':s+'-0','midi':60+ix,'duration':1.,'start':0.,'origin':'transcribed'}
        timing=[{'noteId':event['id'],'sourceStartSeconds':0.,'sourceEndSeconds':.5,'fallback':False}]
        write(sub/'notation.json',{'contourSha256':ch,'notes':[event],'details':{'timing':timing,'version':'v-test'}})
        result['branches'][s]={'inputSha256':h,'gameSha256':file_sha256(sub/'raw.json'),'notation':'v-test','fcpeSha256':ch,
                               'notes':module.scores._line([event],timing,'',4.,1.)}
    write(waves/'receipt.json',receipt);result['receiptSha256']=file_sha256(waves/'receipt.json');write(notes/'result.json',result)
    b=root/'old.coro';asset=b'previous recording';name='assets/old.wav';payload={'format':'coro-bundle','version':1,'workspace':{'source':p,'active':'source','arrangement':{'id':'prior'}},
        'assets':[{'path':name,'bytes':len(asset),'sha256':hashlib.sha256(asset).hexdigest(),'type':'audio/wav'}],'omissions':[]}
    with ZipFile(b,'w') as archive:
        archive.writestr('manifest.json',json.dumps(payload));archive.writestr(name,asset)
    return b,job,waves,notes,root/'new.coro'


@pytest.mark.parametrize('case',['ok','altered-note','other-clock','different-source','swapped-waves','existing-output'])
def test_review_bundle_never_overwrites_or_substitutes_another_source(tmp_path,case):
    args=fixture(tmp_path);b,j,w,n,out=args;before=file_sha256(b);s=json.loads((n/'result.json').read_bytes())
    if case=='altered-note':s['branches']['x']['notes'][0]['midi']+=1;write(n/'result.json',s)
    if case=='other-clock':s['offsetSeconds']=.10;write(n/'result.json',s)
    if case=='different-source':(j/'source.wav').write_bytes(b'different')
    if case=='swapped-waves':(w/'branch-x.wav').write_bytes((w/'branch-y.wav').read_bytes())
    if case=='existing-output':out.write_bytes(b'keep')
    if case=='ok':
        assert module.package(*args)==file_sha256(out)
        with ZipFile(out) as archive:
            result=json.loads(archive.read('manifest.json'));a=result['workspace']['source']['source']['analysis'];assert 'confirmedBranchPhrases' not in a
            assert result['workspace']['arrangement']=={'id':'prior'} and len(result['workspace']['source']['parts'])==1
            for side in 'xy':
                d=a['anonymousDuetReview'][side];assert archive.read(d['audioUrl'][7:])==(w/f'branch-{side}.wav').read_bytes()
    else:
        with pytest.raises(ValueError):module.package(*args)
        if case=='existing-output':assert out.read_bytes()==b'keep'
        else:assert not out.exists()
    assert file_sha256(b)==before
