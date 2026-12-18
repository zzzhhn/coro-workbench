import numpy as np
import pytest
from server import group_response as group


@pytest.mark.parametrize('case', ['new phrase', 'reprise', 'same line', 'no stereo', 'constant width', 'manual'])
def test_a_wide_restatement_or_one_singer_is_not_a_group_entry(monkeypatch, case):
    mid = np.full(5000, .12)
    side, backing = np.full(5000, .005), np.full(5000, .003)
    side[3000:] = .045
    backing[3000:] = .05
    if case == 'constant width':
        side[:] = .045
    monkeypatch.setattr(group, 'stereo_witness', lambda *a, **kw: None if case == 'no stereo' else (mid,side))
    notes, times, harmony = [], [], []
    for i in range(60):
        start = i if i<45 else 60+i-45
        pitch = 60+i%5 if i<45 or case == 'reprise' else 55+i%3
        key = f'game-{i}'
        notes.append(dict(id=key, midi=pitch, start=start, duration=1, origin='transcribed'))
        times.append(dict(noteId=key, sourceStartSeconds=start*.5, sourceEndSeconds=(start+1)*.5, fallback=False))
        if i>=45:
            harmony.append(dict(id=f'bg-{i}', start=start, duration=1, midi=pitch+(12 if case=='same line' else 3)))
    if case == 'manual':
        notes[-1]['origin']='manual'
    results = group.group_entries(notes, times, harmony, None, backing, .5, lambda: None)
    assert bool(results) == (case=='new phrase')
    if results:
        assert [event['id'] for event in results[0]['events']] == [n['id'] for n in notes[-15:]]
