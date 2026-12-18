import copy
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import pytest

from server import narration
from server.storage import Cancelled


def recording(regular=False, lower=True):
    notes, timing = [], []
    rng = np.random.default_rng(32)
    for i in range(160):
        talk = i >= 100
        a = i*.5 + (4 if talk else 0)
        t = a if regular or not talk else a + rng.random()*.49
        p = 65 + i%5 if not talk else (40 if lower else 78) + i%12
        notes.append(dict(id=str(i), start=a*2, duration=.4, midi=p, origin='transcribed'))
        timing.append(dict(noteId=str(i), sourceStartSeconds=t, sourceEndSeconds=min(a+.5, t+.14),
                           sourceIds=[str(i)], fallback=False))
    notes[105]['vocalDelivery'] = 'spoken'
    return notes, timing


def contour():
    t = np.arange(0, 85, .01)
    return dict(time=t, f0=np.where(t < 54, 330, 132 + 27*np.sin(22*t)), activation=np.ones_like(t))


def classify(path, starts, check):
    return [dict(Speech=.94, Singing=.005, Rapping=.01, Choir=.001, Humming=.002) for t in starts]


@pytest.mark.parametrize('lower', [True, False])
def test_speech_keeps_each_attack_with_its_pitch_and_clock(monkeypatch, lower):
    notes, timing = recording(lower=lower)
    before = copy.deepcopy((notes, timing))
    monkeypatch.setattr(narration, '_classify', classify)
    result, reports = narration.mark_narration(notes, timing, .5, Path(), lambda: None, contour())
    assert before == (notes, timing)
    assert result == notes[:100] + [dict(n, vocalDelivery='spoken') for n in notes[100:]]
    assert len(reports[0]['noteIds']) == 59
    assert len(reports[0]['activations']['vocals']) == 3
    assert narration.mark_narration(result, timing, .5, Path(), lambda: None, contour()) == (result, [])


@pytest.mark.parametrize('case', ['rap', 'same-key', 'close', 'manual', 'long-note', 'partial',
                                  'missing', 'singing', 'tie', 'failed'])
def test_dont_relabel_a_singer_or_incomplete_evidence(monkeypatch, case):
    notes, timing = recording(regular=case == 'rap')
    def scores(*args):
        result = classify(*args)
        if case == 'partial':
            return result[:-1]
        if case == 'missing':
            return []
        if case == 'singing':
            result[1]['Singing'] = .4
        if case == 'failed':
            raise OSError('not installed')
        return result
    mock = Mock(side_effect=scores)
    monkeypatch.setattr(narration, '_classify', mock)
    if case == 'same-key':
        for i, n in enumerate(notes[100:]):
            n['midi'] = 41+i%5
    if case == 'close':
        for n in notes[100:]:
            n['midi'] += 24
    if case == 'manual':
        notes[115]['origin'] = 'manual'
    if case == 'long-note':
        timing[-1]['sourceEndSeconds'] += 1
    if case == 'tie':
        notes[132]['tieTo'] = notes[133]['id']
    assert narration.mark_narration(notes, timing, .5, Path(), lambda: None, contour()) == (notes, [])
    if case not in ('partial', 'missing', 'singing', 'failed'):
        mock.assert_not_called()


def test_dont_swallow_cancellation(monkeypatch):
    monkeypatch.setattr(narration, '_classify', Mock(side_effect=Cancelled()))
    with pytest.raises(Cancelled):
        narration.mark_narration(*recording(), .5, Path(), lambda: None, contour())


@pytest.mark.parametrize('case', ['other-stem', 'rap-window', 'stable', 'protected', 'no-contour'])
def test_one_speech_like_window_or_one_stem_is_not_enough(monkeypatch, case):
    def predict(path, starts, check):
        results = classify(path, starts, check)
        if case == 'other-stem' and path.name == 'stem-lead.wav':
            results[-1]['Speech'] = .05
        elif case == 'rap-window':
            results[-1]['Rapping'] = .1
        return results

    monkeypatch.setattr(narration, '_classify', predict)
    notes, timing = recording()
    curve = contour()
    if case == 'stable':
        curve['f0'][:] = 195
    if case == 'no-contour':
        curve = None
    result, receipts = narration.mark_narration(notes, timing, .5, Path(), lambda: None, curve,
                                                protected={'120'} if case == 'protected' else set())
    assert result == notes and not receipts
