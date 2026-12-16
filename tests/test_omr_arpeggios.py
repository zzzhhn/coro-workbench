"""Printed roll association, using synthetic outlines and homr-style MusicXML."""
from io import BytesIO
from xml.etree import ElementTree as ET

import pytest

from server.omr_arpeggios import Arrow, Box, _apply_rolls, _rolls, apply_pdf_arpeggios
from server.omr_text import parse_keep_comments


WAVES = [Box(100, y, 110, y + 20) for y in (100, 118, 136)]
DOWN = Arrow(Box(100, 155, 110, 164), "down")
UP = Arrow(Box(100, 92, 110, 101), "up")


def make_chord(x=134, *, voice=1, staff=1, notation="", offset=0):
    notes = []
    for index, step in enumerate("GEC"):
        y = 105 + 25 * index + offset
        chord = "<chord/>" if index else ""
        extra = notation if not index else ""
        notes.append(f'<note id="{step}-{x}-{voice}">{chord}<pitch><step>{step}</step><octave>4</octave></pitch>'
                     f'<duration>6</duration><voice>{voice}</voice><staff>{staff}</staff>{extra}'
                     f'<lyric><text>la</text></lyric><!-- imgpos: {x}, {y} --></note>')
    return "".join(notes)


def score(*measures):
    body = "".join(f'<measure number="{number}">{notes}</measure>' for number, notes in enumerate(measures, 1))
    return f'<score-partwise version="4.0"><part id="P1">{body}</part></score-partwise>'


def directions(xml):
    return [arpeggio.get("direction") for arpeggio in ET.fromstring(xml).iter("arpeggiate")]


@pytest.mark.parametrize(("tips", "expected"), [([], None), ([DOWN], "down"), ([UP], "up")])
def test_recovers_printed_wave_without_changing_rhythm_or_a_separate_chord(tips, expected):
    raw = score(make_chord() + make_chord(280))
    processed, evidence = _apply_rolls(raw, _rolls(WAVES, tips))

    assert directions(processed) == [expected] * 3
    assert evidence["chordsAdded"] == 1
    assert evidence["directionsAdded"] == int(expected is not None)
    root = parse_keep_comments(processed)
    for note in list(root.iter("note"))[:3]:
        assert [item.tag for item in note if item.tag in {"notations", "lyric"}] == ["notations", "lyric"]
        note.remove(note.find("notations"))
    assert ET.tostring(root) == ET.tostring(parse_keep_comments(raw))


def test_updates_an_existing_unspecified_roll_and_is_idempotent():
    raw = score(make_chord(notation='<notations><slur type="start" number="1"/><arpeggiate number="2"/></notations>'))
    marks = _rolls(WAVES, [DOWN])
    processed, evidence = _apply_rolls(raw, marks)

    assert directions(processed) == ["down"]
    assert ET.fromstring(processed).find(".//notations/arpeggiate").get("number") == "2"
    assert ET.fromstring(processed).find(".//notations/slur").get("type") == "start"
    assert evidence["chordsAdded"] == 0
    assert evidence["directionsAdded"] == 1
    assert _apply_rolls(processed, marks)[0] == processed


def test_two_printed_waves_at_the_same_beat_start_independently():
    lower = [Box(box.left, box.top + 140, box.right, box.bottom + 140) for box in WAVES]
    raw = score(make_chord(notation='<notations><arpeggiate/></notations>') +
                '<backup><duration>6</duration></backup>' +
                make_chord(voice=2, staff=2, offset=140, notation='<notations><arpeggiate/></notations>'))
    marks = _rolls(WAVES + lower, [DOWN])
    result, audit = _apply_rolls(raw, marks)
    signs = list(ET.fromstring(result).iter('arpeggiate'))
    assert [(s.get('number'), s.get('direction')) for s in signs] == [('1', 'down'), ('2', None)]
    assert audit['separateRolls'] == 2
    assert _apply_rolls(result, marks)[0] == result


@pytest.mark.parametrize("notation", [
    '<notations><arpeggiate direction="up"/></notations>',
    '<notations><non-arpeggiate type="top"/></notations>',
])
def test_preserves_explicit_engine_notation(notation):
    raw = score(make_chord(notation=notation))
    processed, evidence = _apply_rolls(raw, _rolls(WAVES, [DOWN]))

    assert processed == raw
    assert evidence["chordsMatched"] == 1
    assert evidence["directionsAdded"] == 0


def test_requires_wave_evidence_and_unambiguous_chord_geometry():
    raw = score(make_chord() + '<backup><duration>6</duration></backup>' + make_chord(138, voice=2))
    assert _apply_rolls(raw, _rolls([], [DOWN]))[0] == raw
    assert _apply_rolls(raw, _rolls(WAVES[:1], [DOWN]))[0] == raw
    assert _apply_rolls(raw, _rolls(WAVES, [DOWN, UP]))[0] == raw
    processed, evidence = _apply_rolls(raw, _rolls(WAVES, [DOWN]))
    assert processed == raw
    assert evidence["sourcesDetected"] == 1
    assert evidence["chordsMatched"] == 0


def test_detached_triangle_does_not_supply_direction():
    raw = score(make_chord())
    detached = Arrow(Box(100, 161, 110, 170), "down")
    processed, evidence = _apply_rolls(raw, _rolls(WAVES, [detached]))
    assert directions(processed) == [None] * 3
    assert evidence["directionsAdded"] == 0


def test_does_not_bind_separate_pitched_attacks_or_unanchored_chord():
    marks = _rolls(WAVES, [DOWN])
    separate = score(make_chord().replace("<chord/>", ""))
    unanchored = score(make_chord().replace("<!-- imgpos: 134, 105 -->", ""))
    assert _apply_rolls(separate, marks)[0] == separate
    assert _apply_rolls(unanchored, marks)[0] == unanchored


def test_extracts_scalable_outline_and_down_arrow_from_pdf():
    pdfium = pytest.importorskip("pypdfium2")
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject

    # A simple narrow S-shaped contour. Rotate the local drawing space so its
    # y-axis points down, as in the recognized page image.
    wave = (
        "5 0 m 6 0 8 2 10 5 c 10 6 10 7 8 9 c 6 12 3 14 4 16 c "
        "4 17 5 18 6 19 c 6 20 5 20 4 20 c 3 19 0 16 0 14 c "
        "0 13 0 12 2 10 c 4 7 7 5 6 3 c 6 2 5 1 5 0 c h f"
    )
    paths = [f"q 1 0 0 -1 100 {400 - y} cm {wave} Q" for y in (100, 118, 136)]
    paths.append("100 245 m 110 245 l 105 236 l h f")
    writer = PdfWriter()
    writer.add_blank_page(width=400, height=400)
    stream = DecodedStreamObject()
    stream.set_data("\n".join(paths).encode("ascii"))
    writer.pages[0][NameObject("/Contents")] = writer._add_object(stream)
    buffer = BytesIO()
    writer.write(buffer)

    raw = score(make_chord() + make_chord(280))
    with pdfium.PdfDocument(buffer.getvalue()) as document:
        processed, evidence = apply_pdf_arpeggios(raw, document, 1, (400, 400))

    assert directions(processed) == ["down"] * 3
    assert evidence["matches"] == [{"partId": "P1", "measure": "1", "staff": "1", "box": [100, 100, 110, 164],
                                    "direction": "down", "action": "added"}]
