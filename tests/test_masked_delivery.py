"""The stable note underneath a moving phrase can capture a mono tracker."""
from copy import deepcopy

import numpy as np
import pytest

from server.vocal_delivery import infer_delivery


def example(*, shift=0, hop=.01, pad=55, change=''):
    t = np.arange(0, 1.4, hop)
    f = np.full_like(t, np.nan)
    for a, b, x, y in [(.08, .40, 66, 60), (.52, .76, 62, 65), (.84, 1.3, 64, 64)]:
        valid = (t >= a) & (t < b)
        f[valid] = shift + np.interp(t[valid], [a, b], [x, y])
    def contour(pitch):
        valid = np.isfinite(pitch)
        return dict(time=t, f0=np.where(valid, 440*2**((pitch-69)/12), 0.), activation=valid*.93)
    p = np.where((t >= .48) & (t < .8), shift+pad, np.nan)
    if change == 'slide':
        p += 22*(t-.6)
    if change == 'missing':
        p[:] = np.nan
    if change == 'echo':
        p = f.copy()
    if change == 'short':
        p[t < .715] = np.nan
    mixed = np.where(np.isfinite(p), p, f)
    if change == 'never-masked':
        mixed = f.copy()
    if change == 'never-heard':
        mixed = p.copy()
    if change == 'third':
        mixed[t >= .48] += 2
    audio = (contour(f), contour(mixed), contour(p))
    gates = [(.08, .23), (.23, .42), (.51, .76), (.84, 1.3)]
    clock = [dict(noteId='src'+str(i),sourceStartSeconds=a,sourceEndSeconds=b,
                  sourceIds=[str(i)],fallback=False) for i,(a,b) in enumerate(gates)]
    audit = infer_delivery(clock, t, f, np.isfinite(f), attack=lambda _: change!='no-attack')
    ids = {e['noteId'] for e in audit['notes']}
    alt = dict(details=dict(timing=clock, vocalDelivery=audit),
               notes=[dict(id=row['noteId'],midi=60+shift,
                           **({'vocalDelivery':'spoken'} if row['noteId'] in ids else {})) for row in clock])
    selected = [dict(row, noteId='dst'+str(i),sourceStartSeconds=row['sourceStartSeconds']+.005)
                for i, row in enumerate(clock)]
    notes = [dict(id=row['noteId'], start=round(row['sourceStartSeconds']*4)/2, duration=.25,
                  origin='transcribed', midi=m+shift) for row,m in zip(selected,[66,62,pad,64])]
    back = [dict(id='singer', sourceStartMs=475,sourceEndMs=795,midi=shift+pad)]
    return notes,selected,alt,audio,back


@pytest.mark.parametrize('shift,hop,pad', [(0,.01,55), (5,.005,68), (-8,.01,58)])
def test_two_articulations_survive_a_sung_partner_above_or_below(shift,hop,pad):
    from server.masked_delivery import resolve
    notes, clock, alt, tracks, backing = example(shift=shift,hop=hop,pad=pad)
    before = deepcopy(notes)
    after, evidence = resolve(notes,clock,alt,*tracks,backing,set())
    assert len(evidence) == 1 and evidence[0]['noteIds'] == ['dst0','dst1','dst2']
    assert evidence[0]['guideId'] == 'singer'
    assert notes == before
    assert after == [dict(n,vocalDelivery='spoken') for n in before[:3]] + before[3:]
    assert resolve(after,clock,alt,*tracks,backing,set()) == (after, [])


@pytest.mark.parametrize('change', ['missing', 'short', 'slide', 'third', 'never-masked', 'never-heard',
                                    'echo','no-attack','unanchored','clock','stale','absent','lyric',
                                    'manual','locked','ambiguous','tie','spoken-guide','octave','split'])
def test_no_rewrite_from_ambiguous_overlap_or_protected_events(change):
    from server.masked_delivery import resolve
    notes, clock, alt, tracks, backing = example(change=change)
    if change == 'unanchored':
        clock[0]['fallback'] = True
    if change == 'clock':
        clock[1]['sourceStartSeconds'] += .09
    if change == 'stale':
        backing[0]['sourceStartMs'] += 450
    if change == 'absent':
        backing.clear()
    if change == 'lyric':
        notes[0]['lyric'] = 'da'
    if change == 'manual':
        notes[2]['origin'] = 'manual'
    if change == 'ambiguous':
        clock.append(dict(clock[0], noteId='other'))
    if change == 'tie':
        notes[1]['tieTo'] = notes[2]['id']
    if change == 'spoken-guide':
        backing[0]['vocalDelivery'] = 'spoken'
    if change == 'split':
        alt['notes'][0].pop('vocalDelivery')
    if change == 'octave':
        tracks[2]['f0'] = tracks[0]['f0']/2
        tracks[1]['f0'][52:76] = tracks[2]['f0'][52:76]
    before = deepcopy(notes)
    assert resolve(notes,clock,alt,*tracks,backing,{'dst1'} if change=='locked' else set()) == (before,[])


def test_stem_contour_must_belong_to_the_same_take(tmp_path):
    from server.masked_delivery import reconcile
    from server.separator_stems import file_sha256
    from server.storage import atomic_json

    notes, clock, alt, (lead, mixed, sung), guide = example()
    folder = tmp_path/'backing'
    folder.mkdir()
    path = folder/'vocals-fcpe.npz'
    np.savez(path, **sung)
    atomic_json(folder/'score-evidence.json', {'contourSha256': file_sha256(path)})
    args = tmp_path, notes, clock, alt, lead, mixed, guide, set()
    after, report = reconcile(*args)
    assert len(report) == 1 and after[0]['vocalDelivery'] == 'spoken'
    np.savez(path, **lead)
    with pytest.raises(ValueError, match='stale'):
        reconcile(*args)
