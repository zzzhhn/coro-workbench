"""Independent checks on recording time, not fixtures with song-specific notes."""
import hashlib
import json
from pathlib import Path
import runpy

import numpy as np
import pytest
import soundfile as sf


audit = runpy.run_path(str(Path(__file__).parents[1] / 'scripts/audit-stem-score.py'))


def test_silent_and_spoken_frames_do_not_prove_a_pitch():
    notes = [dict(start=2, duration=2, midi=56, velocity=1, vocalDelivery='spoken'),
             dict(start=4, duration=2, midi=57, velocity=.7)]
    p = dict(tempo=120, originalAudio=dict(offsetSeconds=-1), parts=[dict(role='lead', notes=notes)])
    assert audit['events'](p, 'lead') == [(1, 2, 57, .7)]
    assert audit['tonal_check']([], None)['status'] == 'insufficient'
    assert audit['drum_check']([], np.array([]))['status'] == 'insufficient'


def test_full_recording_clock_and_octave_disagreement(tmp_path):
    sr = 8000
    tone = .25 * np.sin(2 * np.pi * 220 * np.arange(2 * sr) / sr)
    sf.write(tmp_path / 'stem-lead.wav', tone, sr)
    track = audit['guide'](tmp_path / 'stem-lead.wav', False)
    result = audit['tonal_check']([(0, 1, 57, 1), (1, 2, 69, 1)], track)
    assert result['coverage'] == 1
    assert result['agreement'] == pytest.approx(.5, abs=.02)
    assert result['checkWindows'][0]['start'] == 0


def test_landing_checks_count_once_and_keep_quiet_time_separate():
    t = np.arange(200) * .01
    f = np.where(t < .8, 63, 65).astype(float)
    valid = (t >= .2) & (t < 1.5)
    valid[43:46] = False  # an unstable edge of a held vowel
    power = np.where((t >= .2) & (t < 1.5), -23, -84)
    track = (t, f, valid, power)
    points = audit['stable_entries'](track, False)
    assert points == [(.2, 63), (.8, 65)]
    notes = [(.12, .8, 63, .7), (.89, 1.7, 65, .6)]
    assert audit['match_entries'](notes, points) == dict(checked=2, matched80ms=1)
    assert audit['match_entries'](notes, [(.10, 63), (.18, 63), (.89, 77)])['matched80ms'] == 1
    result = audit['tonal_check'](notes, track)
    assert result['quietSeconds'] == pytest.approx(.7)
    assert result['soundingOverQuietSeconds'] == pytest.approx(.28)


def test_repeated_pitch_matches_in_time_order_not_nearest_first():
    notes = [(1, 1.1, 57, .7), (1.12, 1.3, 57, .8)]
    assert audit['match_entries'](notes, [(1.08, 57), (1.18, 57)])['matched80ms'] == 2


def test_hits_are_distinct_from_drum_labels(tmp_path):
    sr = 22050
    x = np.zeros(4 * sr)
    starts = np.arange(.25, 4, .5)
    for t in starts:
        x[round(t * sr)] = .9
    sf.write(tmp_path / 'stem-drums.wav', x, sr)
    peaks = audit['drum_peaks'](tmp_path / 'stem-drums.wav')
    assert peaks == pytest.approx(starts, abs=.04)
    rows = [(t, t + .1, midi, .7) for t in starts[:-1] for midi in (36, 42)]
    rows.append((3.5, 3.6, 35, .9))
    check = audit['drum_check'](rows, peaks)
    assert (check['onsets'], check['covered'], check['unsupportedLoud']) == (8, 7, 1)


def test_never_compare_different_audio_on_same_clock(tmp_path):
    jobs = []
    for name in ('a', 'b'):
        folder = tmp_path / name
        folder.mkdir()
        jobs.append(folder)
        (folder / 'source.wav').write_bytes(name.encode())
        (folder / 'analysis.wav').write_bytes(b'clock')
        request = dict(id=name, input='source.wav', uploadSha256=hashlib.sha256(name.encode()).hexdigest())
        for k, v in [('status', dict(id=name, status='complete')), ('request', request), ('project', dict(id=name))]:
            (folder / (k+'.json')).write_text(json.dumps(v))
    with pytest.raises(ValueError, match='same upload'):
        audit['compare'](jobs)
