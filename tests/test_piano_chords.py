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
