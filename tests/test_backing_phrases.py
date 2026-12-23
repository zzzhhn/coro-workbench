"""Original, deterministic notes; no model, singer or external recording required."""
from copy import deepcopy

import numpy as np
import pytest

from server import backing_harmony, backing_phrases, backing_spectrum
from server.instrumental_figures import _ripples, figures
from server.backing_spectrum import BASE, TOP, RATE, FPS, _spectrum, salience
from server.storage import Cancelled


def fixture(lead=(67, 69, 71, 72), pitches=(64, 65, 67, 69)):
    notes = [dict(id=f'l{i}', start=i, duration=1, midi=midi) for i, midi in enumerate(lead)]
    project = dict(timeSignature=[4, 4], measures=2, key='C',
                   source={'analysis': {'rhythm': dict(bpm=60, offsetSeconds=.4)}},
                   parts=[dict(id='s', role='lead', notes=notes)])
    peaks = {k: np.zeros((9 * FPS, TOP - BASE + 1)) for k in
             ['lead', 'backing', 'original', 'instrument', 'vocals']}
    for i, (melody, other) in enumerate(zip(lead, pitches)):
        idx = slice(i * FPS + 10, (i + 1) * FPS + 10)
        for name in ('lead', 'original', 'vocals'):
            peaks[name][idx, melody - BASE] = 80
        if other:
            for name in ('backing', 'original', 'vocals'):
                peaks[name][idx, other - BASE] = 32
    return project, peaks


def test_window_interpolation_and_shifted_phrase():
    t = np.arange(RATE) / RATE
    spectrum = _spectrum(np.sin(2 * np.pi * 440 * t), lambda: None)
    assert np.all(np.argmax(spectrum[3:-3], axis=1) == 69 - BASE)
    p, peaks = fixture()
    before = deepcopy(p)
    data = backing_phrases.decode(p, peaks)
    assert len(data['phrases']) == 1
    group = data['phrases'][0]
    assert [n['midi'] for n in group['notes']] == [64, 65, 67, 69]
    assert all(n['observed'] for n in group['notes'])
    assert group['anchors'][1]['id'] == 'l1'
    assert p == before
    assert not backing_phrases.decode(p, peaks, through_beat=2)


def test_real_counterline_survives_an_erroneous_lead_split_but_leakage_does_not():
    project, peaks = fixture()
    peaks['lead'] += peaks['backing']
    peaks['backing'] *= 0
    # Both voices coexist in the unsplit vocal mix and in the original.
    assert backing_phrases.decode(project, peaks)
    peaks['vocals'] = peaks['original'] * 0
    assert not backing_phrases.decode(project, peaks)
    # No raw mix support for this separated signal.
    project, peaks = fixture()
    peaks['original'] *= 0
    assert not backing_phrases.decode(project, peaks)
    # A separated copy of the melody is not harmony.
    project, peaks = fixture(pitches=(67, 69, 71, 72))
    assert not backing_phrases.decode(project, peaks)


def test_do_not_manufacture_a_second_voice_from_overtones_or_speech():
    project, peaks = fixture()
    for name in ('backing', 'original', 'vocals'):
        peaks[name] += np.roll(peaks['backing'].copy(), 12, axis=1) * .7
    data = backing_phrases.decode(project, peaks)
    assert len(data['phrases']) == 1
    project['parts'][0]['notes'][1]['vocalDelivery'] = 'spoken'
    assert not backing_phrases.decode(project, peaks)
    project['parts'][0]['notes'][1].pop('vocalDelivery')
    project['parts'].append(dict(id='second', role='lead', notes=[]))
    assert not backing_phrases.decode(project, peaks)


def test_single_interpolated_pickup_requires_a_concordant_repeat():
    lead, lower = (67, 69, 71, 72, 74), (64, 65, 67, 69, 71)
    project, peaks = fixture(lead + lead, lower + (None,) + lower[1:])
    # Ten beats on the source clock. No direct energy on the repeated pickup.
    project['measures'] = 3
    for key, array in peaks.items():
        peaks[key] = np.concatenate([array[:5 * FPS], array[:5 * FPS], array[5 * FPS:]])
    for k in peaks:
        peaks[k][5 * FPS + 10:6 * FPS + 10, 64 - BASE] = 0
    notes = [n for p in backing_phrases.decode(project, peaks)['phrases'] for n in p['notes']]
    assert [(n['start'], n['midi']) for n in notes if not n['observed']] == [(5, 64)]
    for k in peaks:
        peaks[k][5 * FPS + 10:] *= 0
    notes = [n for p in backing_phrases.decode(project, peaks)['phrases'] for n in p['notes']]
    assert all(n['start'] < 5 for n in notes)


def test_moving_turn_and_static_chord_do_not_share_a_decoder():
    project, peaks = fixture((72,) * 4, (None,) * 4)
    for k in ('backing', 'original', 'vocals'):
        for i, pitch in enumerate([67, 65, 64, 62]):
            peaks[k][35 + round(i * FPS / 4):35 + round((i + 1) * FPS / 4), pitch - BASE] = 42
        peaks[k][60:85, 64 - BASE] = 42
    group = backing_phrases.decode(project, peaks)['phrases'][0]
    assert group['kind'] == 'turn'
    assert [n['midi'] for n in group['notes']] == [67, 65, 64, 62, 64]
    for k in ('backing', 'original', 'vocals'):
        for pitch in [67, 65, 64, 62]:
            peaks[k][:, pitch - BASE] = 42
    data = backing_phrases.decode(project, peaks)
    assert not data or not any(g['kind'] == 'turn' for g in data['phrases'])


def test_only_a_sustained_distinct_note_can_underpin_a_turn():
    project, peaks = fixture((72,) * 4, (None,) * 4)
    for k in ('backing', 'original', 'vocals'):
        peaks[k][10:85, 57 - BASE] = 38
        for i, pitch in enumerate([67, 65, 64, 62]):
            peaks[k][35 + round(i * FPS / 4):35 + round((i + 1) * FPS / 4), pitch - BASE] = 42
        peaks[k][60:85, 64 - BASE] = 42
    def under():
        data = backing_phrases.decode(project, peaks)
        return [p['notes'] for p in data['phrases'] if p['kind'] == 'swell']
    assert under() == [[dict(start=0, duration=3, midi=57, observed=True)]]
    peaks['backing'][35:60, 57 - BASE] = 0
    assert not under()
    for k in ('backing', 'original', 'vocals'):
        peaks[k][:, 60 - BASE] = 42  # octave of the lead
    assert not under()


def test_only_repeated_ordered_attacks_qualify_for_a_sung_roll():
    notes = [81, 77, 74, 70, 65, 62]
    thirds = np.zeros((24, TOP-BASE+1))
    for start in (0, 12):
        for j, note in enumerate(notes):
            thirds[start+j, note-BASE] = 2
    assert _ripples(thirds, .2) == [(t, dict(kind='roll', pitches=notes)) for t in (0, 4)]
    assert not _ripples(thirds[:12], .2)
    thirds[:, np.array(notes)-BASE] = 3
    assert not _ripples(thirds, .2)


def test_ensemble_entry_requires_a_local_change_on_recurring_material():
    lead = [dict(start=4*i+j, duration=1, id=f'{i}-{j}', midi=n)
            for i in range(6) for j, n in enumerate([65, 67, 69, 68])]
    bed = np.zeros((24*FPS, TOP-BASE+1))
    bed[:, [60-BASE, 64-BASE]] = 1
    levels = np.ones(len(bed))
    def cues():
        return figures(lead, bed, levels, 0, 1, 24)
    assert not cues()
    levels[16*FPS:18*FPS] = 4
    assert not cues()  # one crash is not a phrase
    levels[20*FPS:22*FPS] = 4
    assert [(q['start'], q['kind']) for q in cues()] == [(16, 'answer'), (20, 'answer')]
    assert all(q.get('sustained') == [[0, 4], [0, 4]] for q in cues())
    # A second colour that fades halfway through the beat is still a
    # plausible solo reply, but cannot support an independent second line.
    bed[16*FPS:16*FPS+FPS//2, 64-BASE] = 0
    brief, stable = cues()
    assert 4 in brief['colours'][0] and 'sustained' not in brief
    assert stable['sustained'] == [[0, 4], [0, 4]]
    lead[-4]['vocalDelivery'] = 'spoken'
    assert all(c['start'] != 20 for c in cues())
    levels[:] = 6
    assert not cues()


def test_upbeat_is_part_of_the_phrase_only_when_it_reaches_the_crest_early():
    lead = [dict(start=4*i+j, duration=1, id=f'{i}-{j}', midi=n)
            for i in range(6) for j, n in enumerate([64, 65, 67, 69])]
    bed = np.zeros((24*FPS, TOP-BASE+1))
    levels = np.ones(len(bed))
    for t in (18, 22):
        levels[t*FPS:(t+2)*FPS] = 4
        bed[(t-1)*FPS:t*FPS-FPS//2, 69-BASE] = 2
        bed[t*FPS-FPS//2:(t+1)*FPS, 72-BASE] = 2
        bed[(t+1)*FPS:(t+2)*FPS, 69-BASE] = 2
    levels[18*FPS-FPS//2:18*FPS] = 3
    cue, later = figures(lead, bed, levels, 0, 1, 24)
    assert cue['start'] == 18 and cue['approach'] == 9
    assert cue['anchors'][0]['start'] == 17
    assert 'approach' not in later and later['anchors'][0]['start'] == 22
    bed[18*FPS-FPS//2:18*FPS, 69-BASE] = 2
    assert 'approach' not in figures(lead, bed, levels, 0, 1, 24)[0]


def test_two_lines_share_a_vowel_but_do_not_double_the_same_octave():
    project, peaks = fixture((72, 74, 76), (69, 71, 72))
    lead = project['parts'][0]['notes']
    for n in lead:
        n['lyric'] = 'Ooh'
    for i, pitch in enumerate([64, 67, 67]):
        for k in ('backing', 'original', 'vocals'):
            peaks[k][10 + i * FPS:10 + (i+1) * FPS, pitch - BASE] = 23
    data = backing_phrases.decode(project, peaks)
    assert [[n['midi'] for n in g['notes']] for g in data['phrases']] == [[69, 71, 72], [64, 67, 67]]
    # A transient tritone is insufficient support for a second entire vowel.
    for k in ('backing', 'original', 'vocals'):
        peaks[k][35:60, 67 - BASE] = 0
        peaks[k][35:60, 65 - BASE] = 23
    assert len(backing_phrases.decode(project, peaks)['phrases']) == 1
    for k in ('backing', 'original', 'vocals'):
        peaks[k][35:60, 67 - BASE] = 23
        peaks[k][35:60, 65 - BASE] = 0
    lead[1]['lyric'] = 'sing'
    assert len(backing_phrases.decode(project, peaks)['phrases']) == 1


def test_choral_swell_enters_mid_vowel_after_a_quiet_beat():
    project, peaks = fixture((72,)*4, (None,)*4)
    lead = project['parts'][0]['notes'][:1]
    lead[0]['duration'] = 4
    project['parts'][0]['notes'] = lead
    for i, dyad in enumerate([(64, 67), (62, 65)]):
        for pitch in dyad:
            for k in ('backing', 'vocals', 'original'):
                peaks[k][35+i*FPS:35+(i+1)*FPS, pitch - BASE] = 30
    data = backing_phrases.decode(project, peaks)
    assert [[(n['start'], n['midi']) for n in g['notes']] for g in data['phrases']
            if g['kind'] == 'swell'] == [[(1, 64), (2, 62)], [(1, 67), (2, 65)]]
    assert not backing_phrases.decode(project, peaks, through_beat=2)
    lead[0]['vocalDelivery'] = 'spoken'
    assert not backing_phrases.decode(project, peaks)


def test_only_a_connected_final_syllable_can_have_an_inferred_unison():
    p, peaks = fixture(pitches=(64, 65, 67, None))
    lead = p['parts'][0]['notes']
    lead[2]['lyric'] = 'ho-'
    lead[3]['lyric'] = '-me'
    group = backing_phrases.decode(p, peaks)['phrases'][0]
    assert group['notes'][-1] == dict(start=3, duration=1, midi=72, observed=False)
    assert group['anchors'][-1]['id'] == lead[3]['id']
    lead[3]['lyric'] = 'new'
    assert len(backing_phrases.decode(p, peaks)['phrases'][0]['notes']) == 3
    # The shared track alone cannot report a sustained tail when it drops out.
    lead[2]['lyric'] = 'word'
    for signal in peaks.values():
        signal[10+round(2.5*FPS):] = 0
    group = backing_phrases.decode(p, peaks)['phrases'][0]
    assert group['notes'][-1]['duration'] == .5


@pytest.mark.parametrize('missing', ['bass', 'drums', 'instrument'])
@pytest.mark.parametrize('short', [True, False])
def test_an_incomplete_instrument_cannot_erase_the_second_verse(monkeypatch, missing, short):
    def audio(name, *args):
        if name == missing and not short:
            raise OSError('missing stem')
        return np.zeros((RATE if name == missing else 2 * RATE, 2), dtype=np.float32)

    monkeypatch.setattr(backing_spectrum, '_audio', audio)
    inputs = {k: k for k in ('original', 'lead', 'backing', 'vocals', 'instrument', 'bass', 'drums')}
    tracks = backing_spectrum.read_tracks(**inputs, seconds=2)
    assert 'residual' not in tracks and 'width' not in tracks
    assert ('instrument' in tracks) == (missing != 'instrument')
    assert len(tracks['backing']) == 2 * FPS + 1
    assert all(len(t) == len(tracks['backing']) for t in tracks.values())


def test_upload_attach_only_adds_evidence_and_respects_cancellation(tmp_path, monkeypatch):
    p, peaks = fixture()
    before = deepcopy(p)
    for name in ('original', 'stem-lead'):
        (tmp_path / f'{name}.wav').touch()
    class Status:
        update = staticmethod(lambda *args: None)
        check_cancelled = staticmethod(lambda: None)

    monkeypatch.setattr(backing_phrases, 'read_tracks', lambda **kwargs: peaks)
    audit = {}
    result = backing_harmony.attach_phrases(tmp_path, p, audit, Status())
    assert audit['sungPhrases']['count'] == 1
    assert result['source']['analysis']['backingPhrases']['partId'] == 's'
    assert result['parts'] == p['parts'] and p == before

    def fail(**kwargs):
        raise ValueError('unavailable')

    monkeypatch.setattr(backing_phrases, 'read_tracks', fail)
    assert backing_harmony.attach_phrases(tmp_path, p, audit, Status()) == p
    assert audit['sungPhrases']['status'] == 'failed'

    def stop(**kwargs):
        raise Cancelled()

    monkeypatch.setattr(backing_phrases, 'read_tracks', stop)
    with pytest.raises(Cancelled):
        backing_harmony.attach_phrases(tmp_path, p, audit, Status())
