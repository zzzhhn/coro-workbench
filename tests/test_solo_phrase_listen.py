import hashlib
import importlib.util
import json
from pathlib import Path
import pytest


def module(name):
    path=Path(__file__).resolve().parents[1]/'scripts'/f'{name}.py'
    spec=importlib.util.spec_from_file_location(name,path); value=importlib.util.module_from_spec(spec); spec.loader.exec_module(value)
    return value


def test_ballot_scope_and_no_automatic_promotion(tmp_path):
    score=module('score-solo-phrase-votes').tally
    freeze,key,ballot=[tmp_path/k for k in ('freeze','key','ballot')]
    ids=[str(i) for i in range(8)]
    key.write_text(json.dumps({i:{'X':'B','Y':'A'} for i in ids}))
    h=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
    freeze.write_text(json.dumps({'mappingSha256':h(key),'songs':{name:{'windows':[{'id':i} for i in group]} for name,group in [('one',ids[:4]),('two',ids[4:])]}}))
    def run(votes):
        ballot.write_text(json.dumps({'version':1,'freeze':h(freeze),'votes':dict(zip(ids,votes))}));return score(freeze,key,ballot)
    assert run(['X'])['blindGate'] is None
    assert not run(['X']*4+['tie']*4)['blindGate']
    passing=run(['X','X','tie','neither','X','X','Y','tie']); assert passing['blindGate'] and passing['releaseDecision']=='not-authorized'
    assert not run(['X','X','Y','Y','X','X','tie','tie'])['blindGate']
    with pytest.raises(ValueError):run(['invalid'])
    key.write_text(key.read_text()+'\n')
    with pytest.raises(ValueError):run(['X']*8)


def test_solo_render_must_match_manifest_and_contain_only_one_singer(tmp_path):
    sampler=module('solo-phrase-listen'); media=tmp_path/'solo.m4a';media.write_bytes(b'test')
    f={'name':'solo','partIds':['solo'],'file':media.name,'SHA256':sampler.digest(media)}
    def write(): (tmp_path/'audio.json').write_text(json.dumps({'files':[f]}))
    write();assert sampler.solo_file(tmp_path)==media
    f['partIds'].append('bass');write()
    with pytest.raises(ValueError):sampler.solo_file(tmp_path)
    f['partIds'].pop();write();media.write_bytes(b'changed')
    with pytest.raises(ValueError):sampler.solo_file(tmp_path)
