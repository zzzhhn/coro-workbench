import json
from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf

from server import branch_score_review as review
from server.separator_stems import KARA2_SHA256, file_sha256, job_stems, stem_hashes
from server.storage import Cancelled, atomic_json


class Status:
    def update(self, *_): pass
    def check_cancelled(self): pass


def test_live_notation_grid_scalars_match_the_same_saved_json_but_not_boolean_or_nan():
    n={'id':'lead-0','start':np.float64(.5),'duration':np.float64(.25),'midi':61,'origin':'transcribed'}
    t={'noteId':'lead-0','sourceStartSeconds':.24,'sourceEndSeconds':.36,'fallback':False}
    assert review._line([n],[t],'',4,1.)==review._line([json.loads(json.dumps(n))],[t],'',4,1.)
    for bad in (False,np.bool_(True),float('nan'),np.float32('inf')):
        with pytest.raises(ValueError):review._line([{**n,'start':bad}],[t],'',4,1.)


def saved(tmp_path):
    paths = job_stems(tmp_path)
    for i, path in enumerate(paths.values(), 1):
        sf.write(path, np.full((44100, 2), i / 12), 44100)
    hashes = stem_hashes(paths)
    dest = tmp_path / 'backing/kara2'; dest.mkdir(parents=True)
    atomic_json(dest / 'evidence.json', {'sha256': KARA2_SHA256, 'stemSha256': hashes, 'samples': 44100,
        'sampleRate': 44100, 'input': str(paths['vocals'])})
    raw = {'model': 'medium', 'steps': 8, 'thresholds': [.2,.2], 'language':'zh', 'referenceUsed': False,
           'modelHashes': {k+'.onnx':'e'*64 for k in ('encoder','segmenter','estimator','bd2dur','dur2bd')},
           'sourceSha256':hashes['backing'], 'sourceAudio':str(paths['backing']), 'startSeconds':0,
           'seconds':1., 'events':[{'start':.20,'end':.44,'midi':59}]}
    atomic_json(tmp_path / 'backing/raw.json',raw)
    timing = {'noteId':'backing-0','sourceStartSeconds':.20,'sourceEndSeconds':.44,'fallback':False}
    atomic_json(tmp_path/'backing/score-evidence.json',{'details':{'version':'syllable-phrasing-5','timing':[timing]}})
    return {'parts':[{'id':'game-vocals','role':'lead','notes':[{'id':'a','midi':61}]},
            {'id':'harmony-backing','role':'harmony','notes':[{'id':'backing-backing-0','start':.5,'duration':.5,'midi':59,'velocity':.7,'origin':'transcribed'}]}],
            'key':'C','timeSignature':[4,4],'tempo':120.,'measures':2,
            'originalAudio':{'tempo':120.,'duration':1.,'offsetSeconds':0.},
            'source':{'kind':'audio','analysis':{'rhythm':{'bpm':120.,'offsetSeconds':0.},
                'backingHarmony':{'status':'complete','version':'backing-dominant-line-1','rawEvents':1,'scoreNotes':1},
                'game':{'inference':{**{k:v for k,v in raw.items() if k!='events'},'sourceAudio':str(paths['vocals']),'sourceSha256':hashes['vocals']}}}}},raw


@pytest.mark.parametrize('case', ['valid','unvoiced','incorrect-back','wrong-lead','mutated','bad-clock','cancelled'])
def test_symbolic_branch_review_never_assigns_a_solo(tmp_path,monkeypatch,case):
    project,backraw=saved(tmp_path)
    if case=='bad-clock': project['originalAudio']['tempo']=100
    original=deepcopy(project)
    target=tmp_path/'stem-lead.wav'; lead_hash=file_sha256(target)
    call=[]
    def inference(stem, folder, status, grid, key, expected, event_prefix):
        assert stem == target and event_prefix == 'lead'
        call.append(True)
        if case=='cancelled':raise Cancelled()
        if case=='mutated':target.write_bytes((tmp_path/'stem-backing.wav').read_bytes())
        notes = [] if case=='unvoiced' else [{'id':'lead-0','midi':65,'start':.5,'duration':.5,'origin':'transcribed','velocity':.7}]
        timing=[{'noteId':'lead-0','sourceStartSeconds':.19,'sourceEndSeconds':.47,'fallback':False}] if notes else []
        raw={**backraw,'sourceAudio':str(target),'sourceSha256':'a'*64 if case=='wrong-lead' else lead_hash,'events':([{'start':.19,'end':.47,'midi':65}] if notes else [])}
        return notes,{'version':'syllable-phrasing-5','timing':timing},raw
    monkeypatch.setattr(review,'transcribe_branch_file',inference)
    args={'uploadSha256':'1'*64,'branch_scores':True}
    assert review.attach(tmp_path,project,{**args,'branch_scores':False},Status()) is project
    if case=='incorrect-back':(tmp_path/'stem-backing.wav').write_bytes(target.read_bytes())
    if case=='cancelled':
        with pytest.raises(Cancelled):review.attach(tmp_path,project,args,Status())
        return
    out=review.attach(tmp_path,project,args,Status());data=out['source']['analysis'][review.FIELD]
    assert project==original and out['parts']==original['parts']
    if case in ('valid','unvoiced'):
        assert data['status']=='ready' and data['uploadSha256']==args['uploadSha256']
        assert data['stemSha256'] == stem_hashes(job_stems(tmp_path))
        assert [n['midi'] for n in data['backing']]==[59]
        assert [n['midi'] for n in data['lead']]==([] if case=='unvoiced' else [65])
        assert data['backing'][0]['sourceStartMs']==200 and data['backing'][0]['start']==.5
        receipt=json.loads((tmp_path/'branch-scores/result.json').read_bytes());assert not receipt['claimsSingerIdentity']
    else:
        assert data=={'version':review.VERSION,'status':'failed'}
        assert not (tmp_path/'branch-scores/result.json').exists()
    if case in ('incorrect-back','bad-clock'):assert not call
