"""Printed tie endpoints, sounding accidentals and unrelated new attacks."""
from io import BytesIO
from xml.etree import ElementTree as ET

import pytest

from server.omr_ties import Arc, Engraving, Head, Staff, apply_printed_ties, read_engraving


STAFF = Staff(0, 300, 100, 10)
ATTR = ('<attributes><divisions>1</divisions><key><fifths>1</fifths></key>'
        '<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>')


def note(name, x, *, step='F', alter=1, sign='', y=95, chord=False, voice='1'):
    accidental = f'<accidental>{sign}</accidental>' if sign else ''
    return (f'<note id="{name}">{"<chord/>" if chord else ""}<pitch><step>{step}</step>'
            f'<alter>{alter}</alter><octave>4</octave></pitch><duration>1</duration>'
            f'<voice>{voice}</voice><type>quarter</type>{accidental}'
            f'<!-- imgpos: {x}, {y} --></note>')


def score(notes):
    return f'<score-partwise><part id="P1"><measure number="1">{ATTR}{notes}</measure></part></score-partwise>'


def altered_pair(ink=(), neighbour=False):
    raw = score(note('a', 80, alter=0, sign='natural') + note('b', 160, sign='sharp') + note('attack', 225))
    heads = [Head(x, 95, False) for x in (80, 160, 225)]
    if neighbour:
        heads.append(Head(80, 85, False))
    geometry = Engraving([STAFF], [Arc(84, 156, 88, -8)], heads, list(ink))
    return raw, geometry


def test_signed_head_belongs_to_adjacent_staff_while_tie_follows_key():
    raw, geometry = altered_pair([(65, 71, 72, 99)], neighbour=True)
    [(xml, evidence)] = apply_printed_ties([(1, raw, geometry)])
    assert evidence == [{'start': 'a', 'stop': 'b', 'pitchChanged': True}]
    notes = ET.fromstring(xml).findall('.//note')
    assert [n.findtext('pitch/alter') for n in notes] == ['1', '1', '1']
    assert [n.find('accidental') for n in notes] == [None, None, None]
    assert [[e.get('type') for e in n.findall('tie')] for n in notes] == [['start'], ['stop'], []]
    assert apply_printed_ties([(1, xml, geometry)]) == [(xml, [])]


@pytest.mark.parametrize('ink', [[(65, 81, 72, 109)], [(65, 71, 72, 99)]])
def test_printed_natural_or_unexplained_ink_keeps_the_attack_pitch(ink):
    raw, geometry = altered_pair(ink)
    [(xml, _)] = apply_printed_ties([(1, raw, geometry)])
    assert all(n.findtext('pitch/alter', '0') == '0' for n in ET.fromstring(xml).findall('.//note')[:2])


def test_conflicting_printed_accidental_on_continuation_preserves_both():
    raw, geometry = altered_pair([(65, 81, 72, 109), (145, 81, 152, 109)])
    assert apply_printed_ties([(1, raw, geometry)]) == [(raw, [])]


def test_two_halves_at_a_break_only_sustain_the_matching_chord_tone():
    left = score('<forward><duration>3</duration></forward>' + note('a', 265))
    right = score(note('new', 55, step='A', alter=0, y=85) + note('b', 55, chord=True))
    g1 = Engraving([STAFF], [Arc(269, 296, 88, -8)], [Head(265, 95, False)], [])
    g2 = Engraving([STAFF], [Arc(37, 55, 88, -8)], [Head(55, 85, False), Head(55, 95, False)], [])
    pages = [(2, left, g1), (3, right, g2)]
    [(xml1, _), (xml2, events)] = apply_printed_ties(pages)
    assert events == [{'start': 'a', 'stop': 'b', 'pitchChanged': False}]
    assert ET.fromstring(xml1).find(".//note[@id='a']/tie").get('type') == 'start'
    assert ET.fromstring(xml2).find(".//note[@id='new']/tie") is None
    assert ET.fromstring(xml2).find(".//note[@id='b']/notations/tied").get('type') == 'stop'
    for changed in [[pages[0], (4, right, g2)],
                    [pages[0], (3, right, Engraving([STAFF], [], g2.heads, []))],
                    [(2, score(note('a', 265)), g1), pages[1]]]:
        assert apply_printed_ties(changed) == [(xml, []) for _, xml, _ in changed]


def test_repeated_notes_of_a_slurred_phrase_and_voice_or_time_gaps_keep_their_attacks():
    raw, geometry = altered_pair()
    for xml, geom in [
        (raw, Engraving([STAFF], [Arc(72, 215, 77, -28)], geometry.heads, [])),
        (score(note('a', 80) + '<forward><duration>1</duration></forward>' + note('b', 160)), geometry),
        (score(note('a', 80) + note('b', 160, voice='2')), geometry),
        (raw, None),
    ]:
        assert apply_printed_ties([(1, xml, geom)]) == [(xml, [])]


def test_side_attached_chord_tie_follows_the_printed_head_across_a_page():
    def dyad(prefix, x, y):
        return note(prefix + 'f', x, y=y) + note(prefix + 'a', x, step='A', alter=0, y=85, chord=True)

    left = score('<forward><duration>3</duration></forward>' + dyad('l', 265, 116))
    right = score(dyad('r', 55, 118))
    before = Engraving([STAFF], [Arc(273, 289, 99, 8)], [Head(265, 95, False), Head(265, 85, False)], [])
    after = Engraving([STAFF], [Arc(31, 55, 99, 8)], [Head(55, 95, False), Head(55, 85, False)], [])
    output = apply_printed_ties([(1, left, before), (2, right, after)])
    assert output[1][1] == [{'start': 'lf', 'stop': 'rf', 'pitchChanged': False}]
    assert ET.fromstring(output[1][0]).find(".//note[@id='ra']/tie") is None
    # Neither an unrelated attack nor a second equally plausible head establishes a tie.
    for heads in [[Head(55, 85, False)], [Head(55, 85, False), Head(54, 95, False), Head(56, 95, False)]]:
        ambiguous = Engraving([STAFF], after.arcs, heads, [])
        assert apply_printed_ties([(1, left, before), (2, right, ambiguous)]) == [(left, []), (right, [])]


def test_pdf_paths_recover_the_tie_at_two_render_scales():
    pdfium = pytest.importorskip('pypdfium2')
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject

    paths = ['q 1 0 0 -1 0 300 cm 0.5 w']
    paths.extend(f'0 {y} m 300 {y} l S' for y in (60, 70, 80, 90, 100))
    for x in (80, 160):
        paths.append(f'{x-6} 97 m {x-9} 93 {x+1} 87 {x+6} 93 c {x+9} 97 {x-1} 103 {x-6} 97 c h f')
    paths.append('84 88 m 102 81 138 81 156 88 c 156 88 l 138 79 102 79 84 88 c h f Q')
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=300)
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(paths).encode('ascii'))
    writer.pages[0][NameObject('/Contents')] = writer._add_object(stream)
    out = BytesIO()
    writer.write(out)
    with pdfium.PdfDocument(out.getvalue()) as doc:
        for scale in (1, 2):
            geo = read_engraving(doc, 1, (300*scale, 300*scale))
            raw = score(note('a', 80*scale, y=95*scale) + note('b', 160*scale, y=95*scale))
            [(_, evidence)] = apply_printed_ties([(1, raw, geo)])
            assert evidence == [{'start': 'a', 'stop': 'b', 'pitchChanged': False}]
