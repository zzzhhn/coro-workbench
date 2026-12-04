"""Merge per-system homr results into one page, keyed by printed part name.

A page of an engraved conductor's score holds several systems with different
instrumentations (page 1: 2 staves, then 5, then 7). homr groups staves per
page and, on such a page, collapses everything into one part of 315 measures.
Running it per system keeps the grouping right; this module joins those runs.
"""
from server.omr_system_merge import merge_systems


def part(pid, name, measures):
    body = "".join(f'<measure number="{index + 1}">{measure}</measure>'
                   for index, measure in enumerate(measures))
    return f'<score-part id="{pid}"><part-name>{name}</part-name></score-part>', f'<part id="{pid}">{body}</part>'


def score(*parts, divisions=4):
    headers = "".join(p[0] for p in parts)
    bodies = "".join(p[1] for p in parts)
    return (f'<score-partwise version="4.0"><part-list>{headers}</part-list>{bodies}</score-partwise>')


def measure(*notes, divisions=4):
    attrs = f"<attributes><divisions>{divisions}</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>"
    body = "".join(notes)
    return attrs + body


def note(x, y):
    return (f'<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration>'
            f'<voice>1</voice><staff>1</staff><!-- imgpos: {x}, {y} --></note>')


def test_missing_part_in_a_system_gets_rest_measures_with_that_meter():
    first = score(part("P1", "Flute", [measure(note(10, 20))]),
                  part("P2", "Drumset", [measure(note(30, 20))]))
    second = score(part("P1", "Flute", [measure(note(10, 520))]))
    merged = merge_systems([(first, 0), (second, 400)], meters={0: (4, 4), 1: (3, 4)}, page=0, page_offsets=[(0, 0), (0, 400)])
    root = __import__("xml.etree.ElementTree", fromlist=["ElementTree"]).fromstring(merged)
    names = [node.findtext("part-name") for node in root.findall("part-list/score-part")]
    assert names == ["Flute", "Drumset"]
    parts = {node.findtext("part-name") if False else node.get("id"): node for node in root.findall("part")}
    drum = root.findall("part")[1]
    assert len(drum.findall("measure")) == 2
    rest = drum.findall("measure")[1]
    assert rest.find("attributes/time/beats").text == "3"
    assert rest.find("note/rest") is not None


def test_staves_without_a_printed_name_take_the_instrument_of_their_system_ordinal():
    first = score(part("P1", "Flute", [measure(note(10, 20))]),
                  part("P2", "Electric Bass", [measure(note(30, 20))]))
    second = score(part("P1", "Fl.", [measure(note(10, 120))]),
                   part("P2", "El. B.", [measure(note(30, 120))]))
    merged = merge_systems([(first, 0), (second, 500)], meters={0: (4, 4), 1: (4, 4)}, page=0,
                           page_offsets=[(0, 0), (0, 500)])
    assert merged.count('<part-name>Flute</part-name>') == 1
    assert 'imgpos: 10, 620' in merged


def test_grand_staff_pair_keeps_one_instrument_name_on_both_staves():
    first = score(part("P1", "Piano", [measure(note(10, 20))]),
                  part("P2", "Piano", [measure(note(10, 120))]))
    merged = merge_systems([(first, 0)], meters={0: (4, 4)}, page=0,
                           page_offsets=[(0, 0)], names=[["Electric Piano", "Electric Piano"]])
    # One instrument, two physical staves: one part, two staves, and the second
    # staff's notes are tagged staff 2 (the arranger reads parts, not staves).
    root = __import__("xml.etree.ElementTree", fromlist=["ElementTree"]).fromstring(merged)
    parts = root.findall("part")
    assert len(parts) == 1
    assert root.findtext("part-list/score-part/part-name") == "Electric Piano"
    assert [note.findtext("staff") for note in parts[0].iter("note")] == ["1", "2"]
    assert parts[0].findtext("measure/attributes/staves") == "2"


def test_unlabelled_system_takes_the_matching_name_from_a_labelled_system():
    labelled = score(part("P1", "Flute", [measure(note(10, 20))]),
                     part("P2", "Drumset", [measure(note(30, 20))]))
    blank = score(part("P1", "Voice", [measure(note(10, 220))]),
                  part("P2", "Voice", [measure(note(30, 220))]))
    merged = merge_systems([(labelled, 0), (blank, 1)], meters={0: (4, 4), 1: (4, 4)}, page=0,
                           page_offsets=[(0, 0), (0, 0)], names=[["Flute", "Drumset"], ["", ""]])
    root = __import__("xml.etree.ElementTree", fromlist=["ElementTree"]).fromstring(merged)
    names = [node.findtext("part-name") for node in root.findall("part-list/score-part")]
    assert names == ["Flute", "Drumset"]


def test_unnamed_braced_pair_takes_the_name_of_the_piano_in_a_neighbouring_system():
    labelled = score(part("P1", "Flute", [measure(note(10, 20))]),
                     part("P2", "Electric Piano", [measure(note(30, 20))]),
                     part("P3", "Electric Piano", [measure(note(30, 120))]))
    blank = score(part("P1", "Flute", [measure(note(10, 220))]),
                  part("P2", "Voice", [measure(note(30, 220))]),
                  part("P3", "Voice", [measure(note(30, 320))]))
    merged = merge_systems([(labelled, 0), (blank, 1)], meters={0: (4, 4), 1: (4, 4)}, page=0,
                           page_offsets=[(0, 0), (0, 0)],
                           names=[["Flute", "Electric Piano", "Electric Piano"], ["Flute", "", ""]])
    root = __import__("xml.etree.ElementTree", fromlist=["ElementTree"]).fromstring(merged)
    names = [node.findtext("part-name") for node in root.findall("part-list/score-part")]
    assert names == ["Flute", "Electric Piano"]


def test_a_page_missing_an_instrument_still_gets_its_bars_as_rests():
    partial = score(part("P1", "Flute", [measure(note(10, 20))]))
    merged = merge_systems([(partial, 0)], meters={0: (4, 4)}, page=1,
                           page_offsets=[(0, 0)], names=[["Flute"]],
                           order=["Flute", "Drumset"])
    root = __import__("xml.etree.ElementTree", fromlist=["ElementTree"]).fromstring(merged)
    names = [node.findtext("part-name") for node in root.findall("part-list/score-part")]
    assert names == ["Flute", "Drumset"]
    drum = root.findall("part")[1]
    assert len(drum.findall("measure")) == 1
    assert drum.find("measure/note/rest") is not None


def test_late_staff_enters_in_its_printed_system_not_at_the_start_of_the_page():
    from xml.etree import ElementTree as ET

    lead_in = score(part('a', 'Voice', [measure(note(10, 20))] * 2))
    entrance = score(part('a', 'Voice', [measure(note(10, 20))]),
                     part('b', 'Flute', [measure(note(30, 40))]))
    merged = merge_systems([(lead_in, 0), (entrance, 0)], {0: (3, 4), 1: (4, 4)},
                           0, [(0, 0), (0, 400)], order=['Voice', 'Flute'])
    flute = ET.fromstring(merged).findall('part')[1].findall('measure')
    assert [m.get('number') for m in flute] == ['1', '2', '3']
    assert [m.find('note/rest') is not None for m in flute] == [True, True, False]
    assert [m.findtext('note/duration') for m in flute] == ['12', '12', '4']
    assert 'imgpos: 30, 440' in merged


def test_a_monophonic_instrument_is_not_left_with_an_empty_second_staff():
    from server.omr_system_merge import demote_single_staff_instruments

    def two_staff(name):
        header = f'<score-part id="P1"><part-name>{name}</part-name></score-part>'
        body = ('<part id="P1"><measure number="1"><attributes><divisions>1</divisions><staves>2</staves>'
                '<clef number="1"><sign>G</sign><line>2</line></clef>'
                '<clef number="2"><sign>F</sign><line>4</line></clef></attributes>'
                '<note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><staff>1</staff></note>'
                '<note><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><staff>2</staff></note>'
                '</measure></part>')
        return f'<score-partwise version="4.0"><part-list>{header}</part-list>{body}</score-partwise>'

    synth, changed = demote_single_staff_instruments(two_staff('Crystal Synthesizer'), [])
    assert changed == ['Crystal Synthesizer']
    root = __import__('xml.etree.ElementTree', fromlist=['ElementTree']).fromstring(synth)
    assert {note.findtext('staff') for note in root.iter('note')} == {'1'}
    assert root.find('part/measure/attributes/staves') is None
    assert len(root.findall('part/measure/attributes/clef')) == 1

    piano, kept = demote_single_staff_instruments(two_staff('Electric Piano'), [])
    assert kept == []
    assert piano.find('.//staves') is not None


def test_a_chain_of_overlapping_braces_pairs_only_the_unlabelled_grand_staff(monkeypatch):
    """Page 17 of "Out of Time": two synths with a hidden second staff each keep
    a two-staff brace, so the synth, synth, piano RH and piano LH braces overlap.
    Only the piano's lower staff has no label of its own."""
    from server import omr_vector
    from server.omr_vector import Staff, brace_pairs

    space = 82.7
    staves = [Staff(top, top + 4 * space, space, 1138, 9000) for top in (3405, 4265, 5126, 5987)]
    braces = [(3411, 4600, 1030), (4272, 5461, 1030), (5133, 6322, 1030)]
    monkeypatch.setattr(omr_vector, '_brace_spans', lambda document, page: braces)
    # Synth, Synth and the piano's upper staff carry their own label.
    assert brace_pairs(None, 17, staves, [True, True, False, False]) == [(2, 3)]
    # Without the labels, fit alone also joins the two synths into one keyboard.
    assert brace_pairs(None, 17, staves) == [(0, 1), (2, 3)]


def test_homr_grand_staves_are_regrouped_into_the_printed_instruments():
    """homr paired synth+synth and synth+piano RH; the brace pairs piano RH+LH."""
    from xml.etree import ElementTree as ET

    from server.omr_system_merge import regroup_staves

    def staff_note(step, staff, y, voice):
        return (f'<note><pitch><step>{step}</step><octave>4</octave></pitch><duration>4</duration>'
                f'<type>whole</type><voice>{voice}</voice><staff>{staff}</staff><!-- imgpos: 50, {y} --></note>')

    head = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'
    grand = ('<attributes><divisions>1</divisions><staves>2</staves><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'
             '<attributes><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>G</sign><line>2</line></clef></attributes>')
    xml = ('<score-partwise version="4.0"><part-list>'
           '<score-part id="P1"><part-name>Voice</part-name></score-part>'
           '<score-part id="P2"><part-name>Piano</part-name></score-part>'
           '<score-part id="P3"><part-name>Piano</part-name></score-part></part-list>'
           f'<part id="P1"><measure number="1">{head}{staff_note("C", 1, 100, 1)}</measure></part>'
           f'<part id="P2"><measure number="1">{grand}{staff_note("D", 1, 200, 1)}<backup><duration>4</duration></backup>{staff_note("E", 2, 300, 5)}</measure></part>'
           f'<part id="P3"><measure number="1">{grand}{staff_note("F", 1, 400, 1)}<backup><duration>4</duration></backup>{staff_note("G", 2, 500, 5)}</measure></part>'
           '</score-partwise>')
    out, changed = regroup_staves(xml, [[0], [1], [2], [3, 4]], [100, 200, 300, 400, 500])
    assert changed
    root = ET.fromstring(out)
    parts = root.findall('part')
    assert [[n.findtext('pitch/step') for n in p.iter('note')] for p in parts] == [['C'], ['D'], ['E'], ['F', 'G']]
    assert [p.findtext('measure/attributes/staves') for p in parts] == [None, None, None, '2']
    assert [n.findtext('staff') for n in parts[3].iter('note')] == ['1', '2']
    assert [n.findtext('staff') for n in parts[2].iter('note')] == ['1']
    # A lifted staff that does not sit on its printed staff leaves homr's result alone.
    unchanged, moved = regroup_staves(xml, [[0], [1], [2], [3, 4]], [100, 200, 300, 600, 700])
    assert not moved and unchanged == xml


def test_repeated_printed_labels_are_separate_instruments():
    from server.omr_systems import _instrument_keys, _name_instruments

    plan = [{'keys': _instrument_keys([['Voice', 'Synth', 'Synth', 'Synth', 'Electric Piano']],
                                      [[False, False, True, True, True]])},
            {'keys': _instrument_keys([['Synth', 'Electric Piano']], [[True, True]])},
            {'keys': _instrument_keys([['Voice', 'Synth', 'Synth']], [[False, False, False]])}]
    _name_instruments(plan)
    assert plan[0]['keys'] == [['Voice', 'Synth 1', 'Synth 2', 'Synth 3', 'Electric Piano']]
    # A system showing only the braced synth joins the first braced synth.
    assert plan[1]['keys'] == [['Synth 2', 'Electric Piano']]
    assert plan[2]['keys'] == [['Voice', 'Synth 1', 'Synth 4']]


def test_vector_reader_follows_smufl_clefs_flags_slanted_beams_and_dots():
    """Reference reader used to score OMR: four bugs read 34% of values wrong."""
    from server.omr_vector import CLEF_BASE, CLEFS, DOT, Glyph, _Stroke, _beam_levels, _duration

    # U+E062 is the bass clef and U+E052 the octave-lower treble clef.
    assert CLEFS[0xE062] == 'F' and CLEFS[0xE052] == 'G8'
    assert CLEF_BASE['F'] == (2, 4)  # bottom line G2

    space = 80.0
    head = Glyph(0xE0A4, 100, 200, 460, 540)  # filled head, y grows downwards
    up_stem = _Stroke(195, 220, 500, right=203)
    # flag8thUp hangs from the top of an up-stem.
    flag = Glyph(0xE242, 192, 260, 215, 480)
    assert _duration(head, [head, flag], [up_stem], [], space) == 0.25
    # A slanted beam crossing the stem tip counts even though its box is tall.
    beam = [(150, 200), (900, 330), (900, 360), (150, 230)]
    assert _beam_levels(up_stem, [beam], space) == 1
    # Dots sit right of the rightmost head of a chord, and a head on a line
    # takes the dots in the space above it; two dots add 1/2 + 1/4.
    plain = _Stroke(195, 220, 500, right=203)
    chord = Glyph(0xE0A4, 196, 296, 420, 500)  # a second above, pushed right
    dots = [Glyph(DOT, 330, 350, 450, 470), Glyph(DOT, 372, 392, 450, 470)]
    assert _duration(head, [head, chord, *dots], [plain], [], space) == 1.75
