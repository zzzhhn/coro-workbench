from fractions import Fraction as F
from xml.etree import ElementTree as ET

from server.omr_drum_notation import Glyph, decode_drum_system, has_legacy_layout, repair_printed_drums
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


def test_vector_drum_bar_recovers_written_beams_chord_and_distinct_kit_keys():
    from server.omr_instruments import measure_events

    def mark(char, x, y):
        return Glyph(chr(char), x - 6, y - 5, x + 6, y + 5, (x - 6, y))

    glyphs = [mark(0xE0A9, x, 45 if x != 180 else 55) for x in (120, 140, 160, 180, 210, 260)]
    glyphs += [mark(0xE0A4, 160, 65), mark(0xE0DB, 171, 60)]
    glyphs += [mark(0xE0A4, x, 85) for x in (120, 210)]
    glyphs += [mark(0xE4E5, x, 89) for x in (160, 260)]
    stems = [(125, 22, 43), (145, 22, 43), (165, 22, 65), (185, 22, 53),
             (215, 22, 43), (265, 22, 43), (115, 87, 108), (205, 87, 108)]
    beams = [((124, 20), (186, 20), (186, 25), (124, 25))]
    stack = ET.fromstring('<stack left="100" right="300" expected="1"/>')
    drum_staff = staff(50).find("staff")
    bars, signature = decode_drum_system(drum_staff, [stack], (glyphs, stems, beams))
    assert not has_legacy_layout(signature)
    signature.update(signature.copy())
    assert has_legacy_layout(signature)
    assert decode_drum_system(drum_staff, [stack], (glyphs, stems, []))[0] == [None]
    assert decode_drum_system(drum_staff, [stack], (glyphs + [mark(0xE0B9, 231, 60)], stems, beams))[0] == [None]

    instruments = "".join(f'<midi-instrument id="i{k}"><midi-unpitched>{k + 1}</midi-unpitched></midi-instrument>'
                          for k in (36, 38, 42, 46, 54))
    xml = f'''<score-partwise><part-list><score-part id="p"><part-name>Drumset</part-name>{instruments}
    </score-part></part-list><part id="p"><measure number="1"><attributes><divisions>4</divisions></attributes>
    <note><rest/><duration>4</duration><voice>1</voice></note>
    <direction><direction-type><dynamics><p/></dynamics></direction-type><offset>2</offset></direction>
    <barline location="right"/></measure></part></score-partwise>'''
    repaired, summary = repair_printed_drums(xml, [(1, "1", bars)])
    assert summary["hitsByMidi"] == {36: 2, 38: 1, 42: 5, 46: 1, 54: 1}
    measure = ET.fromstring(repaired).find("part/measure")
    events, length, _ = measure_events(measure, 4)
    main_notes = [(at, duration, note.find("instrument").get("id")) for at, duration, note in events
                  if note.find("instrument") is not None]
    assert length == 4
    assert main_notes == [(0, F(1, 2), "i42"), (F(1, 2), F(1, 2), "i42"),
                          (1, F(1, 2), "i38"), (1, F(1, 2), "i54"), (1, F(1, 2), "i42"),
                          (F(3, 2), F(1, 2), "i46"), (2, 1, "i42"), (3, 1, "i42"),
                          (0, 1, "i36"), (2, 1, "i36")]
    assert measure.findtext("direction/offset") == "6"
    assert measure[-1].tag == "barline"
    assert [note.findtext("notehead") for _, _, note in events if note.find("instrument[@id='i54']") is not None] == ["diamond"]
    assert [beam.text for beam in measure.findall(".//beam")] == ["begin", "continue", "continue", "end"]
