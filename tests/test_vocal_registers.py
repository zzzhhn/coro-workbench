"""Sung octave layers must be audible independently of a model's register choice."""
from copy import deepcopy

import numpy as np
import pytest
import soundfile as sf

from server.vocal_registers import measure, reconcile

GRID = {'bpm': 120, 'offsetSeconds': -.5}
BACKING = [{'id': 'pad', 'midi': 57, 'start': 2., 'duration': 3., 'origin': 'transcribed',
            'sourceStartMs': 500, 'sourceEndMs': 2000}]


def fixture(tmp_path, *, front=69, issue='', lower=57):
    rate = 16000
    t = np.arange(3 * rate) / rate
    frequency = 440 * 2 ** ((lower-69) / 12)
    # Unequal timbres, vibrato, pan and attacks. The pad enters later.
    def singer(f, start, release, vibrato, width):
        gate = np.clip(np.minimum(t-start, release-t)*20, 0., 1.)
        phase = np.cumsum(f * 2*np.pi/rate * (1 + .008*np.sin(2*np.pi*vibrato*t)))
        return gate * sum(np.sin(k*phase+.12*k) * gain for k, gain in enumerate(width, 1))

    fg = singer(frequency*(2 if front > lower else 1), .5, 2, 5, [.18, .115, .08, .05, .014, .012])
    low = singer(frequency*(1 if front > lower else 2), .72, 1.85, 3.5, [.11, .035, .064, .01, .015])
    a = np.stack([fg, fg*.95], axis=1)
    b = np.stack([low, -.42*low], axis=1)
    if issue == 'mono':
        b[:, 1] = b[:, 0]
    if issue == 'single':
        b *= 0.
    if issue == 'delayed':
        b = np.stack([np.zeros_like(fg), np.roll(fg, round(rate/(2*frequency)))], axis=1)
    if issue == 'partial':
        b *= (t[:, None] < .89)
    if issue == 'different':
        b = np.stack([.13*np.sin(t*frequency*2*np.pi*1.14)]*2, axis=1)
        b[:, 1] *= -.75
    vox, mix = tmp_path/'vocals.wav', tmp_path/'mix.wav'
    sf.write(vox, a + b, rate)
    sf.write(mix, a if issue == 'no mix support' else a+b, rate)
    return vox, mix


def line(midi=57):
    melody = [{'id': 'm', 'midi': midi, 'start': 2., 'duration': 3., 'origin': 'transcribed'}]
    clock = [{'noteId': 'm', 'sourceStartSeconds': .50, 'sourceEndSeconds': 2.}]
    return melody, clock


@pytest.mark.parametrize('front,printed', [(69, 57), (69, 69), (57, 57), (57, 69)])
def test_find_foreground_from_sound_not_register_or_model(tmp_path, front, printed):
    notes, clock = line(printed)
    original = deepcopy(notes)
    regions = measure(*fixture(tmp_path, front=front), notes, GRID)
    melody, audit = reconcile(notes, clock, GRID, regions, [{**BACKING[0], 'midi': 126-front}])
    assert notes == original
    assert melody == [{**original[0], 'midi': front}]
    pair, = audit['pairs']
    assert pair['main'] == front and pair['support'] == 126-front
    assert .62 < pair['start'] < .90 and 1.67 < pair['end'] < 1.96
    assert pair['anchors'] == ['m']


@pytest.mark.parametrize('issue', ['single', 'mono', 'delayed', 'partial', 'different', 'no mix support'])
def test_one_singer_or_uncertain_octaves_leave_score_untouched(tmp_path, issue):
    notes, clock = line()
    regions = measure(*fixture(tmp_path, issue=issue, front=57), notes, GRID)
    assert not regions
    assert reconcile(notes, clock, GRID, regions, BACKING)[0] == notes


@pytest.mark.parametrize('change', [{'origin': 'manual'}, {'vocalDelivery': 'spoken'}, {'lyric': 'words'},
                                   {'tieTo': 'next'}, {'ornament': 'mordent'}])
def test_never_replace_authored_or_unpitched_material(tmp_path, change):
    notes, clock = line()
    regions = measure(*fixture(tmp_path), notes, GRID)
    assert regions
    notes[0].update(change)
    result, report = reconcile(notes, clock, GRID, regions, BACKING)
    assert result == notes and not report['pairs']


def test_location_never_inferred_from_a_similar_earlier_phrase(tmp_path):
    notes, clock = line()
    notes.extend([{**notes[0], 'id': 'later', 'start': 6}])
    clock.extend([{'noteId': 'later', 'sourceStartSeconds': 2.5, 'sourceEndSeconds': 4}])
    regions = measure(*fixture(tmp_path), notes, GRID)
    result, report = reconcile(notes, clock, GRID, regions, BACKING)
    assert [n['midi'] for n in result] == [69, 57]
    assert len(report['pairs']) == 1


@pytest.mark.parametrize('change', [{'midi': 69}, {'duration': .25}, {'start': 4.75}, {'sourceEndMs': 800},
                                    {'origin': 'manual'}, {'vocalDelivery': 'spoken'}])
def test_unsupported_register_is_not_written(tmp_path, change):
    notes, clock = line()
    regions = measure(*fixture(tmp_path), notes, GRID)
    assert regions
    result, audit = reconcile(notes, clock, GRID, regions, [{**BACKING[0], **change}])
    assert result == notes and audit['pairs'] == []
