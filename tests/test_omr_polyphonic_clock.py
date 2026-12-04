from fractions import Fraction as F
from xml.etree import ElementTree as ET

from server.omr_instruments import measure_events
from server.omr_polyphonic_clock import Attack, _partition, _write


def attack(x, length, ref=None, voice='1', step='C', beams=()):
    is_rest = step is None
    n = ET.fromstring(f'<note id="{ref}">' + ('<rest/>' if is_rest else f'<pitch><step>{step}</step><octave>4</octave></pitch>')
                      + f'<duration>2</duration><voice>{voice}</voice><type>eighth</type></note>')
    return Attack(x, F(length), [n], beams=beams)


def test_equal_sums_alone_cannot_assign_ambiguous_rests():
    a, b = attack(10, 1), attack(10, 1)
    assert _partition([[a], [b]], [attack(40, 1), attack(40, 1)], 2, 8) is None
    assert _partition([[a], [b]], [], 4, 8) is None


def test_rebuilds_a_two_voice_clock_only_from_complete_written_lanes():
    a = attack(10, 1, 'a', beams=((1, 'forward hook'),))
    b = attack(40, 1, 'b', beams=((1, 'backward hook'),))
    c = attack(60, 2, 'c')
    rest = attack(10, 2, 'r', voice='2', step=None)
    d = attack(60, 2, 'd', voice='2')
    m = ET.fromstring('<measure><attributes><divisions>4</divisions></attributes></measure>')
    for group in (a,b,c,rest,d):
        m.append(group.notes[0])
    slur = ET.SubElement(ET.SubElement(b.notes[0], 'notations'), 'slur', type='stop')
    clocks = _partition([[a,b,c], [d]], [rest], 4, 8)
    assert clocks and _write(m, clocks, 4, 4)
    events, _, _ = measure_events(m, 4)
    assert [(n.get('id'), at, dur) for at, dur, n in events] == [('a',0,1),('b',1,1),('c',2,2),('r',0,2),('d',2,2)]
    assert m.findtext('backup/duration') == '16'
    assert m.find('.//slur') is slur
    assert [at.text for at in m.findall('note/beam')] == ['begin','end']


def test_rejects_voice_tie_reassignment_without_partial_edits():
    m = ET.fromstring('<measure/>')
    a,b,c,d = attack(10,1,'a'), attack(20,1,'b'), attack(30,2,'c',voice='2'), attack(10,4,'d',voice='2')
    for g in (a,b,c,d):
        m.append(g.notes[0])
    ET.SubElement(c.notes[0], 'tie', type='start')
    old = ET.tostring(m)
    assert not _write(m, [[(0,a),(1,b),(2,c)],[(0,d)]], 4, 4)
    assert ET.tostring(m) == old
