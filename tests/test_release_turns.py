from copy import deepcopy

import numpy as np
import pytest

from server.release_turns import attach_release_turns


@pytest.mark.parametrize('shift', [-4, 1])
@pytest.mark.parametrize('block', ['none', 'delayed', 'lead', 'backing', 'unison', 'flat', 'rest', 'clock', 'missing'])
def test_recover_high_response_without_inventing_a_solo(tmp_path, shift, block):
    t = np.arange(301)/100
    for name in ('game', 'backing', 'branch-scores'):
        if name == 'backing' and block == 'missing':
            continue
        path = tmp_path/name
        path.mkdir()
        f = np.where(t < 1.12, 70, np.where(t < 1.49, 73, 68)) + shift
        if block == 'flat':
            f = t*0+shift+70
        if name == 'backing' and block == 'unison':
            f = f-12
        active = (t > (.99 if block == 'delayed' else .9)) & (t < 1.67)
        if (name == 'branch-scores' and block != 'lead') or (name == 'backing' and block == 'backing'):
            active[:] = False
        np.savez(path/'vocals-fcpe.npz', time=t, activation=active*1., f0=440*2.**((f-69)/12))
    guide = [dict(id=str(i), midi=m+shift, start=.5+i*.5, duration=.5, origin='transcribed',
                  velocity=.7) for i,m in enumerate((67, 68, 70))]
    data = dict(version='independent-vocals-1', partId='lead', backingPartId='bg', bpm=120,
                offsetSeconds=0, phrases=[dict(branch='backing', kind='harmony', notes=guide[:2])])
    melody = [{**guide[0], 'id':'a', 'start':2.5 if block == 'rest' else 4}]
    p = dict(source=dict(kind='audio', analysis=dict(independentVocals=data,
             rhythm=dict(bpm=120,offsetSeconds=0))), tempo=90 if block == 'clock' else 120,
             parts=[dict(id='lead',role='lead',notes=melody),dict(id='bg',role='harmony',notes=guide)],
             measures=2)
    before = deepcopy(p)
    q = attach_release_turns(tmp_path, p)
    assert before == p and q['parts'] == before['parts']
    if block in ('none', 'delayed'):
        turns = q['source']['analysis']['independentVocals']['releaseTurns']
        assert len(turns) == 1
        assert turns[0]['pickup'] == (2. if block == 'delayed' else 1.5)
        assert [v['midi'] for v in turns[0]['notes']] == [73+shift,68+shift]
        assert [v['start'] for v in turns[0]['notes']] == [2.25,3.]
    else:
        assert q is p
