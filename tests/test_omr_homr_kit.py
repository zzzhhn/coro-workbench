from collections import Counter
from fractions import Fraction
from xml.etree import ElementTree as ET

from server import omr_homr_kit as kit
from server.omr_drum_notation import DrumGroup
from server.omr_system_merge import concatenate_by_name
from server.omr_text import note_position, parse_keep_comments


def raw():
    return '''<score-partwise><part-list><score-part id="p"><part-name>Drumset</part-name></score-part>
    <score-part id="v"><part-name>Voice</part-name></score-part></part-list><part id="p"><measure number="1">
    <attributes><divisions>4</divisions><key><fifths>2</fifths></key><clef><sign>F</sign></clef></attributes>
    <note id="omr-x"><pitch><step>B</step><octave>3</octave></pitch><duration>16</duration></note>
    </measure></part><part id="v"><measure number="1"><note id="keep"><pitch><step>C</step><octave>4</octave></pitch>
    <duration>16</duration><!-- imgpos: 3, 8 --></note></measure></part></score-partwise>'''


class Page:
    def get_size(self):
        return 200, 400


def test_unpitched_ids_and_source_anchors_survive_the_join(monkeypatch, tmp_path):
    voice = [DrumGroup(40., -1, Fraction(1), 0, (('x', 1), ('diamond', 2)),
                       points=((40., 50.), (41., 52.))) for _ in range(4)]
    monkeypatch.setattr(kit, '_decode_page', lambda *args: ([[voice]], Counter({('x', 1): 4, ('diamond', 2): 4})))
    pages = [(i, (100, 200), raw(), [1]) for i in (1, 2)]
    result, receipt = kit.replace_homr_kit([Page(), Page()], pages)
    assert receipt == {'bars': 2, 'hits': 16, 'keys': [46, 54]}
    paths = []
    for i, xml in enumerate(result, 1):
        root = parse_keep_comments(xml)
        assert ET.tostring(root.find("part[@id='v']")) == ET.tostring(parse_keep_comments(raw()).find("part[@id='v']"))
        notes = root.findall("part[@id='p']/measure/note")
        assert len(notes) == 8 and all(n.find('unpitched') is not None for n in notes)
        assert note_position(notes[0]) == (20, 25)
        assert root.findtext("part[@id='p']/measure/attributes/clef/sign") == 'percussion'
        paths.append(tmp_path / f'{i}.xml'); paths[-1].write_text(xml)
    dst = tmp_path / 'joined.xml'; concatenate_by_name(paths, dst)
    root = ET.parse(dst)
    refs = [n.get('id') for n in root.findall('.//note/unpitched/..')]
    assert len(set(refs)) == len(refs) == 16
    mapping = {i.get('id'): int(i.findtext('midi-unpitched')) - 1 for i in root.findall('.//midi-instrument')}
    assert [mapping[n.get('id')] for n in root.findall('part/measure/note/instrument')] == [46, 54] * 8


def test_one_unresolved_page_or_unconfirmed_kit_prevents_partial_conversion(monkeypatch):
    pages = [(n, (100, 200), raw(), [1]) for n in (1, 2)]
    monkeypatch.setattr(kit, '_decode_page', lambda doc, n, *_: None if n == 2 else ([None], Counter({('x', 1): 4})))
    assert kit.replace_homr_kit([Page(), Page()], pages) is None
    assert kit.replace_homr_kit([Page()], pages[:1]) is None
    # A bar with no decoded hits may not erase pitched attacks from homr.
    monkeypatch.setattr(kit, '_decode_page', lambda *args: ([None], Counter({('x', 1): 4, ('diamond', 2): 4})))
    assert kit.replace_homr_kit([Page()], pages[:1]) is None


def test_marked_strokes_are_not_silently_replaced_with_plain_hits():
    xml = raw().replace('<duration>16</duration></note>',
                        '<duration>16</duration><notations><articulations><accent/></articulations></notations></note>')
    assert kit.replace_homr_kit([Page()], [(1, (100, 200), xml, [1])]) is None
