"""Printed pitch recovery on drawn scores with known staff geometry."""
from io import BytesIO
from xml.etree import ElementTree as ET

import pytest

from server.omr_printed_pitch import apply_printed_pitch
from server.omr_ties import read_engraving


def _path(points):
    (x, y), *rest = points
    lines = ' '.join(f'{a} {b} l' for a, b in rest)
    return f'{x} {y} m {lines} h'


def _oval(x, y, width, height):
    w, h = width/2, height/2
    return (f'{x-w} {y} m {x-w} {y-h} {x-w/2} {y-h} {x} {y-h} c '
            f'{x+w/2} {y-h} {x+w} {y-h} {x+w} {y} c '
            f'{x+w} {y+h} {x+w/2} {y+h} {x} {y+h} c '
            f'{x-w/2} {y+h} {x-w} {y+h} {x-w} {y} c h')


def _head(x, y, hollow):
    outline = (f'{x-6} {y+2} m {x-8} {y-2} {x+1} {y-7} {x+6} {y-2} c '
               f'{x+8} {y+2} {x-1} {y+7} {x-6} {y+2} c h')
    if hollow:
        outline += (f' {x-3} {y+1} m {x-4} {y-1} {x+1} {y-3} {x+3} {y-1} c '
                    f'{x+4} {y+1} {x-1} {y+3} {x-3} {y+1} c h')
    return outline + ' f*'


def _natural():
    outside = _path([(50, 121), (50, 142.5), (56.56, 141), (56.56, 149), (58, 149),
                     (58, 127.44), (51.44, 129.4), (51.44, 121)])
    hole = _path([(56.56, 130.8), (56.56, 138.08), (51.44, 139.48), (51.44, 132.2)])
    return outside + ' ' + hole + ' f*'


def _octave_label():
    eight = _oval(110.5, 135, 11, 20)
    upper, lower = _oval(110.5, 129, 5, 5), _oval(110.5, 138.7, 7, 8)
    vee = _path([(116, 128), (118.3, 128), (121, 134), (123.3, 128),
                 (125, 128), (121.5, 137), (120, 137)])
    bee = ('125.5 122 m 127.8 122 l 127.8 128 l 131 126 134 128 134 132 c '
           '134 135 132 137 129 137 c 125.5 137 l')
    counter = _oval(129.7, 132.7, 3.2, 4.4)
    return ' '.join((eight, upper, lower, vee, bee + ' h', counter, 'f*'))


def _document(*, span=False, tie=True, broken_ledger=False, intervening_head=False):
    pdfium = pytest.importorskip('pypdfium2')
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject

    paths = ['q 1 0 0 -1 0 220 cm 0.5 w']
    paths.extend(f'10 {y} m 290 {y} l S' for y in range(100, 141, 10))
    paths.extend((_natural(), _head(72, 135, False), _octave_label(), _head(120, 150, False)))
    if intervening_head:
        paths.append(_head(63, 135, False))
    if span:
        paths.append('137 124 m 249 124 l S')
    for x, hollow in [(180, False), (236, True)]:
        for y in (50, 60, 70, 80, 90):
            if not (broken_ledger and x == 236 and y == 80):
                paths.append(f'{x-9} {y} m {x+9} {y} l S')
        paths.extend((_head(x, 50, hollow), _head(x, 95, hollow)))
    if tie:
        paths.append('187 45 m 200 38 216 38 229 45 c 229 45 l 216 39 200 39 187 45 c f')
    paths.append('Q')
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=220)
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(paths).encode('ascii'))
    writer.pages[0][NameObject('/Contents')] = writer._add_object(stream)
    out = BytesIO()
    writer.write(out)
    return pdfium.PdfDocument(out.getvalue())


def _score(scale, *, key=1):
    def note(ident, step, octave, x, y, *, sharp=False, chord=False, hollow=False, tied=None):
        return (f'<note id="{ident}">{"<chord/>" if chord else ""}<pitch><step>{step}</step>'
                f'{"<alter>1</alter>" if sharp else ""}<octave>{octave}</octave></pitch>'
                f'<duration>{2 if hollow else 1}</duration>{f"<tie type={tied!r}/>" if tied else ""}'
                f'<type>{"half" if hollow else "quarter"}</type><staff>1</staff>'
                f'<!-- imgpos: {x*scale}, {y*scale} --></note>')

    return (f'<score-partwise><part><measure number="2"><attributes><divisions>1</divisions>'
            f'<key><fifths>{key}</fifths></key><clef><sign>G</sign><line>2</line></clef></attributes>'
            + note('natural', 'F', 4, 72, 135, sharp=True)
            + note('octave', 'C', 4, 120, 150)
            + note('chord-a', 'G', 5, 180, 95)
            + note('head-a', 'G', 6, 178, 61, chord=True, tied='start')
            + note('chord-b', 'G', 5, 236, 95, hollow=True)
            + note('head-b', 'G', 6, 202, 61, chord=True, hollow=True, tied='stop')
            + '</measure></part></score-partwise>')


def _pitches(xml):
    return {n.get('id'): (n.findtext('pitch/step'), n.findtext('pitch/alter', '0'),
                          n.findtext('pitch/octave')) for n in ET.fromstring(xml).iter('note')}


@pytest.mark.parametrize('scale', [1, 2])
def test_repairs_three_printed_pitches_and_keeps_the_tie(scale):
    xml = _score(scale)
    size = (300*scale, 220*scale)
    with _document() as pdf:
        geometry = read_engraving(pdf, 1, size)
        result, evidence = apply_printed_pitch(xml, pdf, 1, size, geometry)
        assert [(e['note'], e['reason']) for e in evidence] == [
            ('natural', 'printed-natural'), ('octave', 'printed-8vb'),
            ('head-a', 'printed-ledger'), ('head-b', 'printed-ledger'),
        ]
        assert apply_printed_pitch(result, pdf, 1, size, geometry) == (result, [])
    assert _pitches(result) == {
        'natural': ('F', '0', '4'), 'octave': ('C', '0', '3'),
        'chord-a': ('G', '0', '5'), 'head-a': ('B', '0', '6'),
        'chord-b': ('G', '0', '5'), 'head-b': ('B', '0', '6'),
    }
    root = ET.fromstring(result)
    assert root.findtext(".//note[@id='natural']/accidental") == 'natural'
    assert [e.get('type') for e in root.iter('tie')] == ['start', 'stop']


@pytest.mark.parametrize('options, key, blocked', [
    ({'span': True}, 1, {'octave'}),
    ({'tie': False}, 1, {'head-a', 'head-b'}),
    ({'broken_ledger': True}, 1, {'head-a', 'head-b'}),
    ({'intervening_head': True}, 1, {'natural'}),
    ({}, -1, {'head-a', 'head-b'}),
])
def test_ambiguous_marks_leave_recognized_pitches_alone(options, key, blocked):
    xml, size = _score(1, key=key), (300, 220)
    with _document(**options) as pdf:
        geometry = read_engraving(pdf, 1, size)
        result, evidence = apply_printed_pitch(xml, pdf, 1, size, geometry)
        assert {e['note'] for e in evidence} == {'natural', 'octave', 'head-a', 'head-b'} - blocked
        assert {n: _pitches(result)[n] for n in blocked} == {n: _pitches(xml)[n] for n in blocked}


def test_no_engraving_leaves_the_xml_byte_for_byte():
    xml = _score(1)
    assert apply_printed_pitch(xml, None, 1, (300, 220), None) == (xml, [])
