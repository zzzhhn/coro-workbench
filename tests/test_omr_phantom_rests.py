"""Rests that homr reports on a printed notehead of a vector score."""
from fractions import Fraction as F
from xml.etree import ElementTree as ET

from server.omr_instruments import measure_events
from server.omr_phantom_rests import _repair_measure
from server.omr_vector import Glyph, Staff

STAFF = Staff(100, 140, 10, 0, 400)  # treble: bottom line E4 at y=140; E5 at y=105, G5 at y=95


def head(x, y, char=0xe0a4):
    return Glyph(char, x - 5, x + 5, y - 4, y + 4)


def note(ref, xy, step=None, octave=5, duration=4, voice='1', chord=False, alter=None):
    body = '<chord/>' if chord else ''
    if step:
        body += f'<pitch><step>{step}</step>' + (f'<alter>{alter}</alter>' if alter else '') + f'<octave>{octave}</octave></pitch>'
    else:
        body += '<rest/>'
    n = ET.fromstring(f'<note id="{ref}">{body}<duration>{duration}</duration><type>quarter</type>'
                      f'<voice>{voice}</voice><staff>1</staff></note>')
    n.append(ET.Comment(f' imgpos: {xy[0]}, {xy[1]} '))
    return n


def measure(*items):
    m = ET.fromstring('<measure number="1"/>')
    for item in items:
        m.append(item)
    return m


def backup(length):
    b = ET.Element('backup')
    ET.SubElement(b, 'duration').text = str(length)
    return b


def events(m):
    return [(n.get('id'), at, d, n.findtext('pitch/step') or 'rest') for at, d, n in measure_events(m, 4)[0]]


def test_second_voice_rest_on_an_unread_chord_head_becomes_that_chord_tone():
    # Printed: half rest, then an E-flat5 + G5 quarter chord. homr read the E-flat
    # and put a voice-2 quarter rest on the G head.
    glyphs = [Glyph(0xe4e4, 40, 50, 115, 125), head(200, 105), head(200, 95)]
    m = measure(note('r', (45, 120), duration=8), note('e', (200, 105), 'E', alter=-1),
                backup(4), note('x', (200, 95), voice='2'), note('t', (300, 120), duration=4))
    receipt = []
    _repair_measure(m, 4, F(4), -3, glyphs, [STAFF], (1, 1), receipt)
    assert receipt == [{'note': 'x', 'reason': 'rest-on-unread-head', 'action': 'chord-tone', 'pitch': 'G5'}]
    assert events(m) == [('r', 0, 2, 'rest'), ('e', 2, 1, 'E'), ('x', 2, 1, 'G'), ('t', 3, 1, 'rest')]
    assert m.find("note[@id='x']/voice").text == '1'


def test_duplicate_rest_on_a_head_already_read_is_removed_without_moving_others():
    # Printed (bar 58 shape): half rest, eighth rest, E-flat5 + G5 quarter, eighth
    # rest. homr added a quarter rest on the G head before reading the chord.
    glyphs = [Glyph(0xe4e4, 40, 50, 115, 125), Glyph(0xe4e6, 140, 150, 115, 125), head(200, 95), head(200, 105)]
    m = measure(note('r', (45, 120), duration=8), note('s', (145, 120), duration=2), note('x', (198, 94)),
                note('g', (200, 95), 'G'), note('e', (200, 105), 'E', alter=-1, chord=True),
                note('t', (300, 120), duration=2))
    receipt = []
    _repair_measure(m, 4, F(4), -3, glyphs, [STAFF], (1, 1), receipt)
    assert receipt == [{'note': 'x', 'reason': 'rest-on-read-head', 'action': 'removed'}]
    assert events(m) == [('r', 0, 2, 'rest'), ('s', 2, F(1, 2), 'rest'), ('g', F(5, 2), 1, 'G'),
                         ('e', F(5, 2), 1, 'E'), ('t', F(7, 2), F(1, 2), 'rest')]


def test_a_printed_rest_or_an_ambiguous_head_leaves_the_measure_alone():
    printed_rest = [head(200, 105), head(200, 95), Glyph(0xe4e5, 205, 215, 88, 108)]
    for glyphs in (printed_rest, [head(200, 95), head(200, 99)]):
        m = measure(note('e', (200, 105), 'E', alter=-1), backup(4), note('x', (200, 97), voice='2'),
                    note('t', (300, 120), duration=12))
        old = ET.tostring(m)
        receipt = []
        _repair_measure(m, 4, F(4), -3, glyphs, [STAFF], (1, 1), receipt)
        assert receipt == [] and ET.tostring(m) == old


def test_a_printed_rest_homr_skipped_fills_the_one_lane_with_that_hole():
    from server.omr_phantom_rests import _restore_printed_rests
    # Voice 1: one whole note. Voice 2: quarter rest, C5 eighth, [printed
    # eighth rest homr skipped], half rest -> voice 2 is half a beat short.
    def bar(with_rest_glyph=True, recognized_rest=False):
        # homr interleaves the voices, so the lane's cursor jumps the hole.
        m = measure(note('q', (90, 120), duration=4, voice='2'),
                    note('c', (200, 125), 'C', duration=2, voice='2'))
        if recognized_rest:
            m.append(note('r', (250, 130), duration=2, voice='2'))
        m.append(backup(8 if recognized_rest else 6))
        m.append(note('a', (100, 80), 'A', duration=8))
        m.append(note('h', (300, 128), duration=8, voice='2'))
        glyphs = [Glyph(0xe4e6, 245, 255, 125, 135)] if with_rest_glyph else []
        return m, glyphs
    m, glyphs = bar()
    before = events(m)
    receipt = []
    _restore_printed_rests(m, 4, F(4), glyphs, [STAFF], (1, 1), receipt)
    after = events(m)
    assert receipt == [{'note': 'c-rest', 'reason': 'printed-rest-unread', 'action': 'rest-restored', 'value': '1/2'}]
    assert ('c-rest', F(3, 2), F(1, 2), 'rest') in after
    assert [e for e in after if e[0] != 'c-rest'] == before
    for args in ((False, False), (True, True)):
        m, glyphs = bar(*args)
        receipt = []
        _restore_printed_rests(m, 4, F(4), glyphs, [STAFF], (1, 1), receipt)
        assert receipt == []
