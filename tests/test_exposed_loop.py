"""No audio fixture: exposed drum/vowel chops versus an actual sung entrance."""
from types import SimpleNamespace

import numpy as np
import pytest

from server.vocal_patterns import exposed_loop


@pytest.mark.parametrize('count_in, length, phase', [(0, 3, 0), (1, 4, 2), (2, 6, 1)])
@pytest.mark.parametrize('kind', ['chops', 'sung', 'phrase', 'pad', 'silent', 'noise', 'one-off'])
def test_exposed_loop_needs_repeated_timbre_and_no_stable_voice(count_in, length, phase, kind):
    start, stop = count_in*16, (count_in+length)*16
    size = (3, stop+16)
    field = SimpleNamespace(t=np.arange(size[1])*.125, curve=np.zeros((*size, 6)),
                            activity=np.zeros(size), novel=np.zeros(size),
                            vowel=np.zeros((*size, 5)), voiced=np.zeros((*size, 12)))
    rng = np.random.default_rng(25)
    field.vowel[2, start:stop] = np.tile(rng.normal(size=(16, 5))*5, (length, 1))
    hits = np.arange(start+phase, stop, 4)
    field.novel[2, hits] = field.activity[2, hits] = 9
    field.novel[2, start] = field.activity[2, start] = 9
    if kind == 'sung':
        field.voiced[1] = 69
    if kind == 'phrase':
        field.voiced[1, start+6:start+10] = 65
    if kind == 'pad':
        field.voiced[0] = 69
    if kind == 'silent':
        field.curve[:, :, 5] = -50
    if kind == 'noise':
        field.vowel[2] = rng.normal(size=(size[1], 5))*8
    if kind == 'one-off':
        field.activity[:, start+16:] = 0
    result = exposed_loop(field, stop)
    if kind == 'chops':
        assert (result['start'], result['end']) == (start/4, stop/4)
        assert result['attacks'] == (hits/4).tolist()
    else:
        assert result is None
