from fractions import Fraction
from xml.etree import ElementTree as ET

import pytest

from server import omr_tuplets as omr


class Page:
    def get_rotation(self):
        return 0

    def close(self):
        pass


def fixture(monkeypatch, label, depths, *, bracket=False, backup=None):
    xs = [60 + 30 * i for i in range(len(depths))]
    # The bracket may begin inside an existing straight beam. The secondary
    # beams of the four 32nds must not be inferred from the number "3".
    beams = [omr.Beam(30 if bracket else xs[0], xs[-1], 120, 120, 6)]
    for level in range(2, max(depths) + 1):
        selected = [x for x, d in zip(xs, depths) if d >= level]
        beams.append(omr.Beam(selected[0], selected[-1], 120 - 9*(level-1), 120 - 9*(level-1), 6))
    stems = [(x, 50, 124) for x in ([30, *xs] if bracket else xs)]
    middle = (xs[0] + xs[-1]) / 2
    boxes = [dict(text=label, box=[middle-6, 126, middle+6, 146])]
    monkeypatch.setattr(omr, 'pdf_page_boxes', lambda page, size: boxes)
    monkeypatch.setattr(omr, '_geometry', lambda page, size: (
        beams, stems, [(xs[0]-1, xs[-1]+3, 135)] if bracket else []))
    old = 8
    def note(x, voice='1'):
        return (f'<note id="v{voice}-{x}"><pitch><step>C</step><octave>5</octave></pitch>'
                f'<duration>2</duration><voice>{voice}</voice><type>16th</type>'
                f'<!-- imgpos: {x},50 --></note>')
    notes = ''.join(note(x) for x in ([30, *xs] if bracket else xs))
    rewind = f'<backup><duration>{backup}</duration></backup>{note(460, "2")}' if backup else ''
    xml = (f'<score-partwise><part id="other"><measure number="7"><attributes><divisions>{old}</divisions>'
           f'</attributes>{notes}{rewind}</measure><measure number="8">{note(75)}</measure></part></score-partwise>')
    return xml, boxes


@pytest.mark.parametrize('label,depths,actual,normal', [
    ('7:4', [1]*7, 7, 4), ('9', [3]*9, 9, 8), ('3', [2, 3, 3, 3, 3], 3, 2)])
def test_printed_ratio_and_per_stem_written_lengths(monkeypatch, label, depths, actual, normal):
    mixed = len(set(depths)) > 1
    xml, _ = fixture(monkeypatch, label, depths, bracket=mixed)
    page = [Page()]
    result, matches = omr.apply_pdf_tuplets(xml, page, 1, (500, 500))
    assert matches == [dict(part='other', measure='7', actual=actual, normal=normal, notes=len(depths))]
    first, second = ET.fromstring(result).findall('.//measure')
    div = int(first.findtext('attributes/divisions'))
    notes = first.findall('note')
    if mixed:
        assert Fraction(int(notes.pop(0).findtext('duration')), div) == Fraction(1, 4)
    assert [Fraction(int(n.findtext('duration')), div) for n in notes] == [
        Fraction(normal, actual * 2**d) for d in depths]
    assert [n.findtext('type') for n in notes] == [omr._TYPES[d] for d in depths]
    assert [e.get('type') for e in first.iter('tuplet')] == ['start', 'stop']
    assert second.findtext('attributes/divisions') == '8' and second.findtext('note/duration') == '2'
    assert omr.apply_pdf_tuplets(result, page, 1, (500, 500)) == (result, [])


def test_full_backup_scales_with_voice_but_ambiguous_position_is_preserved(monkeypatch):
    for backup in (14, 5):
        xml, _ = fixture(monkeypatch, '7:4', [1]*7, backup=backup)
        result, matches = omr.apply_pdf_tuplets(xml, [Page()], 1, (500, 500))
        if backup == 5:
            assert not matches and result == xml
        else:
            measure = ET.fromstring(result).find('.//measure')
            div = int(measure.findtext('attributes/divisions'))
            assert int(measure.findtext('backup/duration')) == div * 2
            assert int(measure.findall('note')[-1].findtext('duration')) == div // 4


def test_page_number_or_ambiguous_voice_cannot_retime_score(monkeypatch):
    xml, boxes = fixture(monkeypatch, '7', [1]*7)
    duplicate = xml.replace('</part>', '</part>' + xml.split('<score-partwise>')[1].split('</score-partwise>')[0])
    assert omr.apply_pdf_tuplets(duplicate, [Page()], 1, (500, 500)) == (duplicate, [])
    boxes[0]['box'] = [144, 201, 156, 221]
    assert omr.apply_pdf_tuplets(xml, [Page()], 1, (500, 500)) == (xml, [])


def mixed_beam(monkeypatch):
    xml, _ = fixture(monkeypatch, '3', [2, 2, 2], bracket=True)
    root = omr.parse_keep_comments(xml)
    measure = root.find('.//measure')
    for note, status in zip(measure.findall('note'), ('begin', 'continue', 'continue', 'end')):
        for level in ('1', '2'):
            ET.SubElement(note, 'beam', number=level).text = status
    following = ET.SubElement(measure, 'note', id='following')
    ET.SubElement(following, 'rest')
    ET.SubElement(following, 'duration').text = '4'
    return root


def set_position(root, note_id, x, y):
    note = root.find(f".//note[@id='{note_id}']")
    next(child for child in note if child.tag is ET.Comment).text = f' imgpos: {x},{y} '


def test_full_beam_restores_outside_eighth_and_anchors_following_onset(monkeypatch):
    root = mixed_beam(monkeypatch)
    set_position(root, 'v1-90', 86, 104)
    xml = ET.tostring(root, encoding='unicode')
    corrected, matches = omr.apply_pdf_tuplets(xml, [Page()], 1, (500, 500))
    assert matches == [dict(part='other', measure='7', actual=3, normal=2, notes=3)]
    measure = ET.fromstring(corrected).find('.//measure')
    div = int(measure.findtext('attributes/divisions'))
    notes = measure.findall('note')
    lengths = [Fraction(int(n.findtext('duration')), div) for n in notes]
    assert lengths == [Fraction(1, 2), *[Fraction(1, 6)] * 3, Fraction(1, 2)]
    assert sum(lengths[:-1]) == 1
    assert notes[0].findtext('type') == 'eighth'
    assert notes[0].find('time-modification') is None
    assert [n.findtext("beam[@number='1']") for n in notes[:4]] == ['begin', 'continue', 'continue', 'end']
    assert [n.findtext("beam[@number='2']") for n in notes[:4]] == [None, 'begin', 'continue', 'end']
    assert [n.findtext('time-modification/actual-notes') for n in notes[1:4]] == ['3'] * 3
    assert notes[1].find("notations/tuplet[@type='start']").get('bracket') == 'yes'
    assert notes[3].find("notations/tuplet[@type='stop']") is not None
    assert omr.apply_pdf_tuplets(corrected, [Page()], 1, (500, 500)) == (corrected, [])


@pytest.mark.parametrize('missing_evidence', ['total', 'continuity', 'middle-x', 'end-y'])
def test_full_beam_requires_timing_and_geometry_to_accept_an_outlier(monkeypatch, missing_evidence):
    root = mixed_beam(monkeypatch)
    set_position(root, 'v1-90', 86, 104)
    outside = root.find(".//note[@id='v1-30']")
    if missing_evidence == 'total':
        outside.find('duration').text = '4'
        outside.find('type').text = 'eighth'
    elif missing_evidence == 'continuity':
        outside.find("beam[@number='1']").text = 'end'
    elif missing_evidence == 'middle-x':
        set_position(root, 'v1-90', 105, 104)
    else:
        set_position(root, 'v1-120', 120, 96)
    xml = ET.tostring(root, encoding='unicode')
    assert omr.apply_pdf_tuplets(xml, [Page()], 1, (500, 500)) == (xml, [])
