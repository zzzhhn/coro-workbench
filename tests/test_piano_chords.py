import numpy as np
import pytest

from server.backing_spectrum import BASE, FPS, TOP
from server.stem_harmony import analyze_accompaniment


@pytest.mark.parametrize('root', [49, 53, 55])
@pytest.mark.parametrize('quality', ['minor', 'passing', 'other', 'alone'])
def test_a_loud_octave_does_not_hide_a_quieter_seventh_on_a_measured_piano_line(root, quality):
    piano = np.zeros((4*FPS, TOP-BASE+1), dtype=np.float32)
    # The third is clearer than the fifth. A seventh lasts through the
    # decay, not merely at this key strike. Silence in the next bar is real.
    piano[:2*FPS, root-BASE] = 40
    if quality != 'alone':
        piano[:2*FPS, root+3-BASE] = 15
        piano[:2*FPS, root+7-BASE] = 10
        piano[:5 if quality == 'passing' else 2*FPS, root+10-BASE] = 6
    spectra = {'piano': piano, 'other': np.zeros_like(piano)}
    if quality == 'other':
        spectra['other'] = piano*2
    bass = [dict(role='bass', notes=[dict(start=0, duration=4, midi=root-12)])]
    chords, report = analyze_accompaniment(None, bass, 8, 120, 0, spectra=spectra, piano_line=True)
    if quality == 'alone':
        assert not chords
        return
    assert len(chords) == 1 and chords[0]['duration'] == 4
    assert chords[0]['pitches'] == [root, root+3, root+7] + ([root+10] if quality == 'minor' else [])
    assert bool(report.get('pianoBalance')) == (quality != 'other')
    assert not analyze_accompaniment(None, bass, 8, 120, 0, spectra=spectra)[1].get('pianoBalance')


@pytest.mark.parametrize('root', [48, 53, 57])
@pytest.mark.parametrize('suffix,shape', [
    ('m6/9', (0, 3, 7, 9, 14)), ('6/9', (0, 4, 7, 9, 14)),
    ('9', (0, 4, 7, 10, 14)), ('7sus4', (0, 5, 7, 10)),
])
def test_joint_piano_colours_need_each_note_not_a_substitute_seventh(root, suffix, shape):
    piano = np.zeros((4*FPS, TOP-BASE+1), dtype=np.float32)
    for i in shape:
        piano[:, root+i-BASE] = 24 if not i else 10
    bass = [dict(role='bass', notes=[dict(start=0, duration=8, midi=root-12)])]

    def hear():
        return analyze_accompaniment(None, bass, 8, 120, 0, spectra={'piano': piano}, piano_line=True)[0]

    heard = hear()
    assert len(heard) == 1 and heard[0]['pitches'] == [root+i for i in shape]
    assert heard[0]['symbol'].endswith(suffix)
    # The same pitches occur in passing but no longer ring together.
    piano[3:, root+shape[-1]-BASE] = 0
    assert all(row['pitches'] != [root+i for i in shape] for row in hear())


@pytest.mark.parametrize('case', ['decay', 'rest', 'new', 'octaves', 'other'])
def test_follow_only_a_continuous_piano_release_to_its_measured_stop(case):
    beat = .8
    piano = np.zeros((6*FPS, TOP-BASE+1), dtype=np.float32)
    other = np.zeros_like(piano)
    first, edge, stop = (round(beat*FPS*i) for i in (2, 4, 5.25))
    triad = np.array([49, 53, 56])-BASE
    piano[first:edge, triad] = [40, 18, 15]
    tones = {'new': triad+2, 'octaves': np.array([49,61,73])-BASE}.get(case,triad)
    tail = other if case == 'other' else piano
    tail[edge:stop,tones] = [.63,.48,.51]
    if case == 'rest':
        tail[edge-4:edge+3] = 0
    bass = [dict(role='bass', notes=[dict(start=2, duration=2, midi=37)])]
    chords, _ = analyze_accompaniment(None, bass, 7, 60/beat, 0,
                                      spectra={'piano':piano, 'other':other}, piano_line=True)
    assert len(chords) == 1
    assert chords[0]['start'] == 2
    assert chords[0]['duration'] == (3.25 if case=='decay' else 2)
