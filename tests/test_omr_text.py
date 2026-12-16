"""Text layer rules (PROTOCOL-text v6) on hand-made geometry; no OCR or homr run."""
from xml.etree import ElementTree as ET

from server.omr_text import TextBox, apply_text_layer, harmony_element, note_signature


def note(step, x, y=110, duration=1, chord=False, rest=False):
    pitch = "<rest/>" if rest else f"<pitch><step>{step}</step><octave>4</octave></pitch>"
    return f"<note>{'<chord/>' if chord else ''}{pitch}<duration>{duration}</duration><voice>1</voice><staff>1</staff><!-- imgpos: {x}, {y} --></note>"


def score(measures):
    body = "".join(f'<measure number="{i + 1}">{"<attributes><divisions>1</divisions></attributes>" if i == 0 else ""}{m}</measure>' for i, m in enumerate(measures))
    return f'<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list><part id="P1">{body}</part></score-partwise>'


# One staff from y=100 to 120 (interline 5), x 100..900, page 1000 x 1000.
STAFF = "0 0.5 0.11 0.8 0.02\n"
XML = score([note("C", 200) + note("D", 300) + note("E", 400) + note("F", 500), note("G", 600) + note("A", 700) + note("B", 800) + note("C", 850)])


def lyrics(xml):
    root = ET.fromstring(xml)
    return [(n.find("pitch/step").text, ly.get("number"), ly.findtext("syllabic"), ly.findtext("text")) for n in root.iter("note") for ly in n.findall("lyric")]


def test_lyrics_attach_by_x_with_hyphenation_and_notes_unchanged():
    boxes = [TextBox("Hel-lo", (170, 125, 330, 133)), TextBox("world", (390, 125, 410, 133))]
    new, evidence = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    assert lyrics(new) == [("C", "1", "begin", "Hel"), ("D", "1", "end", "lo"), ("E", "1", "single", "world")]
    assert note_signature(XML) == note_signature(new)
    assert evidence["applied"] and evidence["lyrics"] == 3


def test_second_verse_needs_overlap_and_a_dropped_syllable_stays_in_verse_one():
    boxes = [
        TextBox("one", (190, 125, 210, 132)), TextBox("two", (290, 125, 310, 132)),
        TextBox("three", (390, 134, 410, 141)),  # printed lower, but under a note no verse-1 syllable uses
        TextBox("uno", (190, 143, 210, 150)), TextBox("dos", (290, 143, 310, 150)),
    ]
    new, _ = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    got = lyrics(new)
    assert ("E", "1", "single", "three") in got
    assert ("C", "2", "single", "uno") in got and ("D", "2", "single", "dos") in got


def test_chords_go_above_and_performance_terms_and_chord_text_below_are_not_lyrics():
    boxes = [TextBox("Bb7", (590, 90, 610, 97)), TextBox("N.C.", (190, 125, 210, 132)), TextBox("a tempo", (380, 125, 420, 132)), TextBox("pizz.", (690, 125, 710, 132))]
    new, evidence = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    assert lyrics(new) == []
    harmony = ET.fromstring(new).findall("part/measure")[1].find("harmony")
    assert harmony.findtext("root/root-step") == "B" and harmony.findtext("root/root-alter") == "-1" and harmony.findtext("kind") == "dominant"
    reasons = {b["text"]: b.get("reason") for b in evidence["boxes"]}
    assert reasons["N.C."] == "chord text below staff is not sung"
    assert reasons["pizz."] == "performance terms, not sung text"


def test_part_name_from_left_margin_and_cjk_split_per_character():
    boxes = [TextBox("人", (40, 104, 55, 116)), TextBox("声", (56, 104, 71, 116)), TextBox("你沉默", (150, 125, 450, 133))]
    new, evidence = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    assert ET.fromstring(new).findtext("part-list/score-part/part-name") == "人声"
    assert ET.fromstring(new).findtext("part-list/score-part/part-abbreviation") == "人声"
    assert [t for *_, t in lyrics(new)] == ["你", "沉", "默"]


def test_staff_file_is_mapped_back_from_homr_autocrop():
    # Same staff, but homr wrote it relative to a crop at (100, 50) of size 800 x 900.
    cropped = "0 0.5 0.0555556 1.0 0.0222222\n"
    new, evidence = apply_text_layer(XML, cropped, (1000, 1000), [TextBox("la", (190, 125, 210, 132))], crop=(100, 50, 800, 900))
    assert evidence["applied"] and lyrics(new) == [("C", "1", "single", "la")]


def test_groups_follow_note_positions_not_staff_counts():
    # A piano-only intro system above: an extra staff box with no Voice notes in it.
    staves = "0 0.5 0.05 0.8 0.02\n" + STAFF
    new, evidence = apply_text_layer(XML, staves, (1000, 1000), [TextBox("la", (190, 125, 210, 132))])
    assert evidence["applied"] and lyrics(new) == [("C", "1", "single", "la")]


def test_harmony_parsing_slash_and_minor_seventh():
    element = harmony_element("F#m7/C#")
    assert element.findtext("root/root-step") == "F" and element.findtext("kind") == "minor-seventh"
    assert element.findtext("bass/bass-step") == "C" and element.findtext("bass/bass-alter") == "1"
    assert harmony_element("N.C.").findtext("kind") == "none"


def test_keyboard_grand_staff_never_takes_lyrics():
    grand = "1 0.5 0.13 0.8 0.06\n"  # one grand staff box y 100..160
    new, evidence = apply_text_layer(XML, grand, (1000, 1000), [TextBox("la la", (190, 165, 310, 173))])
    assert lyrics(new) == []
    assert any(b.get("reason", "").startswith("below a grand staff") for b in evidence["boxes"])


def test_caption_spanning_many_notes_is_not_sung():
    # Eight onsets under a 2-word caption: a heading, not a lyric line.
    wide = score([note(s, x) for s, x in zip("CDEFGABC", range(150, 950, 100))])
    new, evidence = apply_text_layer(wide, STAFF, (1000, 1000), [TextBox("Ankunft", (150, 125, 450, 133)), TextBox("Extrapost", (500, 125, 900, 133))])
    assert lyrics(new) == []
    assert any("does not follow" in b.get("reason", "") for b in evidence["boxes"])


def test_footnote_numbers_and_lone_letters_are_not_sung():
    boxes = [TextBox("1.275 1.60 8m", (190, 125, 410, 132)), TextBox("Q", (590, 125, 605, 132))]
    new, evidence = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    assert lyrics(new) == []


def test_run_together_words_split_at_capitals_under_notes():
    new, _ = apply_text_layer(XML, STAFF, (1000, 1000), [TextBox("DurchFeld", (170, 125, 330, 133))])
    assert [t for *_, t in lyrics(new)] == ["Durch", "Feld"]


def test_chord_spellings_used_in_lead_sheets_parse():
    from server.omr_text import CHORD, chord_text

    kinds = {t: harmony_element(t).findtext("kind") for t in ["CMaj7", "C7+", "E-7", "Am9", "G7sus", "E7(#5)", "Fm7b5", "C°7", "Bb6"]}
    assert kinds == {"CMaj7": "major-seventh", "C7+": "augmented-seventh", "E-7": "minor-seventh", "Am9": "minor-ninth",
                     "G7sus": "suspended-fourth", "E7(#5)": "augmented-seventh", "Fm7b5": "half-diminished", "C°7": "diminished-seventh",
                     "Bb6": "major-sixth"}
    assert not any(CHORD.match(chord_text(word)) for word in ["And", "Be", "For", "Auld", "No", "Black"])


def test_glued_chords_are_split_and_lone_letters_are_not():
    from server.omr_text import split_glued_chords

    parts = split_glued_chords(TextBox("D7/F#A7/E", (0, 0, 100, 10)))
    assert [p.text for p in parts] == ["D7/F#", "A7/E"] and parts[0].box[2] <= parts[1].box[0] + 1e-6
    assert split_glued_chords(TextBox("AB", (0, 0, 20, 10))) is None
    assert split_glued_chords(TextBox("And", (0, 0, 20, 10))) is None


def test_chord_far_above_next_system_belongs_to_it():
    # System 1 staff y 100..120, system 2 staff y 300..320; the chord at y 200 is far from both.
    two = score([note("C", 200) + note("D", 400), note("E", 200, y=310) + note("F", 400, y=310)])
    two = two.replace('<measure number="2">', '<measure number="2"><print new-system="yes"/>')
    staves = "0 0.5 0.11 0.8 0.02\n0 0.5 0.31 0.8 0.02\n"
    new, _ = apply_text_layer(two, staves, (1000, 1000), [TextBox("G7", (190, 200, 215, 212))])
    harmonies = [m.find("harmony") is not None for m in ET.fromstring(new).findall("part/measure")]
    assert harmonies == [False, True]


def test_ocr_parser_survives_empty_and_placeholder_word_results():
    from server.omr_text_extract import parse_ocr_result

    assert parse_ocr_result(None, None, None, (("", 1.0, None),)) == []
    line = [[0, 0], [10, 0], [10, 5], [0, 5]]
    boxes = parse_ocr_result([line], ["Hi"], [0.9], [()])
    assert boxes == [{"text": "Hi", "box": [0.0, 0.0, 10.0, 5.0], "conf": 0.9}]
    words = parse_ocr_result([line], ["a b"], [0.9], [[("a", 0.8, [[0, 0], [3, 0], [3, 5], [0, 5]]), ("", 1.0, None), ("b", 0.7, [[5, 0], [8, 0], [8, 5], [5, 5]])]])
    assert [w["text"] for w in words] == ["a", "b"]


def test_performance_marks_and_ocr_spellings_are_not_lyrics_but_sung_words_are():
    from server.omr_text import is_mark

    # D4: abbreviations and OCR spellings found under keyboard staves of real scans.
    for word in ["Poc", "PocP", "dol", "dol.", "f'z", "fz", "Volti.", "cresc.", "M.D.", "Ped.", "rallent.", "Una corda", "pp."]:
        assert is_mark(word), word
    for word in ["Ach", "die", "Lied", "Pferde", "Sonne", "Prima", "Dolor", "Pedro", "Fin", "mit"]:
        assert not is_mark(word), word


def test_noncharacters_from_pdf_text_layer_never_break_the_page():
    # The real "Out of Time" PDF carries U+FFFE between a staff name and its
    # marker glyph. Writing that into XML made the whole page unparseable and
    # the homr upload failed after recognition had finished.
    boxes = [
        TextBox("Piano \ufffe", (20, 104, 95, 116)),
        TextBox("la\ufffe", (190, 125, 210, 132)),
        TextBox("G7\ufffe", (590, 90, 610, 97)),
    ]
    new, evidence = apply_text_layer(XML, STAFF, (1000, 1000), boxes)
    root = ET.fromstring(new)  # must parse
    assert root.findtext("part-list/score-part/part-name") == "Piano"
    assert lyrics(new) == [("C", "1", "single", "la")]
    assert root.findall("part/measure")[1].findtext("harmony/root/root-step") == "G"
    assert note_signature(XML) == note_signature(new)
    assert evidence["lyrics"] == 1
