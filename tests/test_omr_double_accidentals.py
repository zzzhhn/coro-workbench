from xml.etree import ElementTree as ET

import pytest

from server.omr_double_accidentals import _repair
from server.omr_ties import Arc
from server.omr_vector import Glyph, Staff


def raw():
    def note(ref, voice, x):
        return (f'<note id="omr-3-{ref}"><pitch><step>E</step><octave>4</octave></pitch>'
                f'<duration>4</duration><voice>{voice}</voice><type>whole</type><!-- imgpos: {x}, 100 --></note>')
    attrs = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>'
    return f'<score-partwise><part><measure>{attrs}{note(1, 2, 80)}</measure><measure>{note(2, 1, 160)}</measure></part></score-partwise>'


STAFF = Staff(60, 100, 10, 0, 300)
HEADS = [Glyph(0xe0a2, x-7, x+7, 95, 105) for x in (80, 160)]
CLEF = Glyph(0xe050, 2, 8, 60, 100)
TIE = Arc(89, 151, 101, 6)


@pytest.mark.parametrize('char,alter,sign', [(0xe264, -2, 'flat-flat'), (0xe263, 2, 'double-sharp')])
def test_double_sign_carries_on_ink_not_voice_number(char, alter, sign):
    glyphs = [CLEF, Glyph(char, 55, 68, 78, 103, 100), *HEADS]
    xml, marks = _repair(raw(), glyphs, [STAFF], [TIE], (1, 1))
    root = ET.fromstring(xml)
    first, second = root.findall('.//note')
    assert marks == [{'note': 'omr-3-1', 'reason': 'printed-double-accidental', 'alter': alter, 'tieStop': 'omr-3-2'}]
    assert [n.findtext('pitch/alter') for n in (first, second)] == [str(alter)] * 2
    assert [n.findtext('accidental') for n in (first, second)] == [sign, None]
    assert [n.findtext('voice') for n in (first, second)] == ['2', '1']
    assert second.find('notations/tied').get('id') == 'coro-optical-omr-3-1-stop'
    assert _repair(xml, glyphs, [STAFF], [TIE], (1, 1)) == (xml, [])


def test_ordinary_repeat_is_not_tied_and_ambiguous_registration_is_untouched():
    glyphs = [CLEF, Glyph(0xe264, 55, 68, 78, 103, 100), *HEADS]
    xml, marks = _repair(raw(), glyphs, [STAFF], [], (1, 1))
    assert 'tieStop' not in marks[0] and ET.fromstring(xml).find('.//tie') is None
    assert ET.fromstring(xml).findall('.//note')[1].find('pitch/alter') is None
    for confused in ([*glyphs, Glyph(0xe0a2, 76, 90, 95, 105)],
                     [g for g in glyphs if g != CLEF],
                     [CLEF, Glyph(0xe264, 55, 68, 78, 103, None), *HEADS]):
        assert _repair(raw(), confused, [STAFF], [TIE], (1, 1)) == (raw(), [])
