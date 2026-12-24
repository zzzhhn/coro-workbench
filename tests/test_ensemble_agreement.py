"""Listening agreement uses synthetic archives, never a personal rehearsal."""
from copy import deepcopy
import hashlib
import json
from zipfile import ZipFile

import pytest

from scripts.ensemble_agreement import audit, check, compare, tracks


def note(key, midi, start=0, **kw):
    return dict(id=key, start=start, duration=1, midi=midi, velocity=.7, **kw)


def part(label, role='harmony', *notes):
    return dict(id=label, role=role, shortName=label, notes=list(notes))


def workspace():
    # The source has an anacrusis bar, the reference arrangement does not.
    src = part('vox', 'lead', note('phrase', 60, 3))
    clock = dict(timeSignature=[6, 8], tempo=120)
    audio = dict(offsetSeconds=-1.5, tempo=120, url='bundle:assets/mix.bin', duration=3)
    voices = [part('A lead', 'lead'), part('second', 'lead', note('phrase', 60)),
              part('S1', 'harmony', note('u', 67)), part('S2', 'harmony', note('v', 67)),
              part('A', 'harmony', note('alt', 60)), part('T.'), part('B.', 'bass'),
              part('VP', 'percussion', note('kick', 36))]
    return dict(source=dict(**clock, parts=[src], measures=3, originalAudio=audio),
                arrangement=dict(**clock, parts=voices, measures=2,
                                 arrangement=dict(options=dict(leadPartId='vox'), measureMap=[2, 3])))


def archive(path, data, recording=b'recording', *, declared=None):
    asset = dict(path='assets/mix.bin', bytes=len(recording), sha256=hashlib.sha256(declared or recording).hexdigest())
    with ZipFile(path, 'w') as z:
        z.writestr(asset['path'], recording)
        z.writestr('manifest.json', json.dumps(dict(format='coro-bundle', version=1, workspace=data, assets=[asset])))
    return path


def test_clock_and_assignment_do_not_depend_on_which_soloist_sings(tmp_path):
    ref = workspace()
    ref['arrangement']['parts'][0]['notes'] = [note('extra', 72)]
    current = workspace()
    score = current['arrangement']
    score['parts'][0]['notes'] = [note('upper', 72, vocalTask='recorded-lead')]
    score['parts'][1]['notes'][0]['vocalTask'] = 'lead-response'
    score['parts'][1]['notes'].extend([note('rest', None), dict(note('quiet', 55), velocity=0)])
    for voice in score['parts']:
        for n in voice['notes']:
            n['start'] += 3
    del score['arrangement']['measureMap']
    score['measures'] = 3
    current['source']['originalAudio'].update(fileUrl='bundle:assets/mix.bin', url='bundle:assets/decoded.wav')
    r = audit(archive(tmp_path/'old.coro', ref), archive(tmp_path/'new.coro', current))
    assert r['voices']['Solo']['onset']['f1'] == 1
    assert r['voices']['foreground']['onset']['f1'] == 0  # octave selected as lead
    assert r['voices']['Source']['onset']['f1'] == 1
    assert [v['passed'] for v in check(r, (.93, .85, .85)).values()] == [False, True, True]


def test_chair_section_and_doubled_unison_have_different_costs():
    r = tracks(workspace())
    p = deepcopy(r)
    p['S2'], p['A'] = p['A'], p['S2']
    assert compare(r, p)['choir']['pooled']['onset']['f1'] == 1
    assert compare(r, p)['choir']['bySection']['onset']['matched'] == 1
    p['S2'] = []
    results = compare(r, p)
    assert results['sections']['S']['frames']['recall'] == .5
    assert results['sections']['S']['onset']['precision'] == 1
    p['S1'], p['S2'] = [], p['S1']
    r['S2'] = []
    assert compare(r, p)['sections']['S']['onset']['f1'] == 1
    assert compare(r, p)['choir']['byChair']['onset']['matched'] == 0


def test_no_retiming_and_no_credit_for_speech_as_a_matching_pitch():
    current = workspace()
    voices = current['arrangement']['parts']
    voices[2]['notes'][0]['start'] = .11  # 55 ms late
    voices[3]['notes'][0]['duration'] = .75  # 125 ms shorter
    voices[4]['notes'][0]['vocalDelivery'] = 'spoken'
    voices[-1]['notes'][0]['midi'] = 38
    v = compare(tracks(workspace()), tracks(current))['voices']
    assert v['S1']['onset']['matched'] == 0
    assert v['S2']['onset']['matched'] == 1 and v['S2']['release']['matched'] == 0
    assert v['S2']['frames']['recall'] == .76
    assert v['A']['onset']['predicted'] == 0 and v['A']['attacks']['matched'] == 1
    assert v['VP']['attacks']['matched'] == 1 and v['VP']['onset']['matched'] == 0


def test_refuse_silent_lineage_loss_and_unmapped_notes():
    ref = workspace()
    ref['arrangement']['parts'][1]['notes'][0]['id'] = 'other'
    with pytest.raises(ValueError, match='source ID'):
        compare(tracks(ref), tracks(workspace()))
    for bars in ([1, 1], [1, 4], [2], [2, None]):
        ref['arrangement']['arrangement']['measureMap'] = bars
        with pytest.raises(ValueError, match='bar map'):
            tracks(ref)
    ref['arrangement']['arrangement']['measureMap'] = [1, 3]
    ref['arrangement']['parts'][1]['notes'][0]['start'] = 2.5
    with pytest.raises(ValueError, match='crosses a cut'):
        tracks(ref)


def test_bound_to_the_same_original_recording(tmp_path):
    p = workspace()
    ref = archive(tmp_path/'reference.coro', p)
    with pytest.raises(ValueError, match='Different'):
        audit(ref, archive(tmp_path/'other.coro', p, b'other'))
    with pytest.raises(ValueError, match='digest'):
        audit(ref, archive(tmp_path/'stale.coro', p, b'changed', declared=b'recording'))
    with pytest.raises(ValueError, match='itself'):
        audit(ref, ref)
