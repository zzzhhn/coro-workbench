from fractions import Fraction as F
from xml.etree import ElementTree as ET

from server.omr_instruments import add_printed_hats, hat_slots, normalize_audiveris_kit, same_written_events, system_labels


def staff(y):
    part = ET.Element("part")
    lines = ET.SubElement(ET.SubElement(part, "staff", left="100"), "lines")
    for dy in range(0, 50, 10):
        ET.SubElement(ET.SubElement(lines, "line"), "point", x="100", y=str(y + dy))
    return part


def test_names_geometry_and_split_keyboard():
    boxes = [{"text": text, "box": [5, y - 3, 80, y + 3]} for text, y in
             [("Fl.", 20), ("El. Pno.", 160), ("D. Set", 295)]]
    parts = [staff(y) for y in (0, 100, 180, 275)]
    assert [f[0] for f in system_labels(parts, boxes)] == [
        "Flute", "Electric Piano (upper staff)", "Electric Piano (lower staff)", "Drumset"]
    assert system_labels([staff(0)], [{"text": "Fl.", "box": [110, 19, 120, 23]}]) == [None]


def test_hat_requires_matching_staff_position_and_unambiguous_rhythm():
    stack = ET.fromstring('<stack left="100" right="300"><slot x-offset="50" time-offset="1/4"/>'
                          '<slot x-offset="54" time-offset="3/8"/><slot x-offset="100" time-offset="1/2"/></stack>')
    assert hat_slots(staff(50).find("staff"), [stack], [(150, 45), (200, 45), (240, 45), (200, 65)]) == [(0, F(2))]


def test_audiveris_xml_drum_index_and_evidence_overlay():
    defs = "".join(f'<score-instrument id="i{key}"><instrument-name>{name}</instrument-name></score-instrument>'
                   f'<midi-instrument id="i{key}"><midi-unpitched>{key}</midi-unpitched></midi-instrument>'
                   for key, name in [(35, "Acoustic_Bass_Drum"), (38, "Acoustic_Snare"), (42, "Closed_Hi_Hat")])
    xml = f'''<score-partwise><identification><encoding><software>Audiveris 5.11.0</software></encoding></identification>
    <part-list><score-part id="p"><part-name>Drumset</part-name>{defs}</score-part></part-list>
    <part id="p"><measure number="1"><attributes><divisions>4</divisions></attributes>
    <note><unpitched><display-step>G</display-step></unpitched><duration>4</duration><instrument id="i42"/><voice>1</voice></note>
    <barline location="right"/></measure></part></score-partwise>'''
    normal = normalize_audiveris_kit(xml)
    assert ET.fromstring(normal).findtext('.//midi-instrument[@id="i42"]/midi-unpitched') == "43"
    assert normalize_audiveris_kit(normal) == normal
    assert same_written_events(xml, normal)
    repaired, count = add_printed_hats(normal, [(1, [(0, F(0)), (0, F(1, 2)), (0, F(5))])])
    assert count == 1 and add_printed_hats(repaired, [(1, [(0, F(1, 2))])])[1] == 0
    assert ET.fromstring(repaired).find("part/measure")[-1].tag == "barline"
    assert not same_written_events(xml, repaired)
