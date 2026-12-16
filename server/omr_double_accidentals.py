"""Read positive SMuFL double signs on registered heads; never infer them from the key."""
from collections import defaultdict
from dataclasses import dataclass
from fractions import Fraction
from xml.etree import ElementTree as ET

from .omr_text import note_position, parse_keep_comments
from .omr_ties import _alter, _clef_bottom, _level_arc, _meter, _tie
from .omr_vector import ACCIDENTALS, CLEF_BASE, CLEFS, STEPS, read_page, staff_boxes


HEAD_TYPES = {0xE0A2: {'whole'}, 0xE0A3: {'half'}, 0xE0A4: {'quarter', 'eighth', '16th', '32nd', '64th'}}
SIGNS = {0xE263: (2, 'double-sharp'), 0xE264: (-2, 'flat-flat')}


@dataclass
class Reading:
    note: ET.Element
    part: ET.Element
    bar: int
    beat: Fraction
    duration: Fraction
    meter: Fraction | None
    row: int
    x: float
    y: float


def _arcs(page):
    from ctypes import byref, c_float, c_int
    from pypdfium2 import raw

    height = page.get_size()[1]
    arcs = []
    for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH], max_depth=1):
        if raw.FPDFPath_CountSegments(obj) != 7:
            continue
        fill, stroke = c_int(), c_int()
        if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)) or not fill.value or stroke.value:
            continue
        segs = [raw.FPDFPath_GetPathSegment(obj, i) for i in range(7)]
        if [raw.FPDFPathSegment_GetType(s) for s in segs] != [raw.FPDF_SEGMENT_MOVETO] + [raw.FPDF_SEGMENT_BEZIERTO]*6:
            continue
        points = []
        for seg in segs:
            x, y = c_float(), c_float()
            raw.FPDFPathSegment_GetPoint(seg, byref(x), byref(y))
            px, py = obj.get_matrix().on_point(x.value, y.value)
            points.append((px, height - py))
        # Leland's two cubics share the end vertex; the outlined variant
        # inspected by _level_arc has that same vertex twice.
        arc = _level_arc(points[:4] + points[3:])
        if arc:
            arcs.append(arc)
    return arcs


def _located_notes(root, scale):
    notes = []
    for part in root.findall('part'):
        clefs = {}
        divisions, meter = 1, None
        for mi, measure in enumerate(part.findall('measure')):
            cursor = at = Fraction(0)
            for node in measure:
                if node.tag == 'attributes':
                    divisions = int(node.findtext('divisions', str(divisions)))
                    meter = _meter(node, meter)
                    for c in node.findall('clef'):
                        clefs[c.get('number', '1')] = _clef_bottom(c)
                elif node.tag in ('backup', 'forward'):
                    cursor += Fraction(int(node.findtext('duration')), divisions) * (-1 if node.tag == 'backup' else 1)
                elif node.tag == 'note' and node.find('grace') is None:
                    length = Fraction(int(node.findtext('duration', '0')), divisions)
                    if node.find('chord') is None:
                        at, cursor = cursor, cursor + length
                    xy, bottom = note_position(node), clefs.get(node.findtext('staff', '1'))
                    if xy is None or bottom is None or node.find('pitch') is None or length <= 0:
                        continue
                    level = 7 * int(node.findtext('pitch/octave')) + STEPS.index(node.findtext('pitch/step'))
                    x, y = xy[0]*scale[0], xy[1]*scale[1]
                    notes.append(Reading(node, part, mi, at, length, meter, level - bottom, x, y))
    return notes


def _repair(xml, glyphs, staves, arcs, scale):
    root = parse_keep_comments(xml)
    notes = _located_notes(root, scale)
    heads = [g for g in glyphs if g.char in HEAD_TYPES]

    def owner(head):
        eligible = [s for s in staves if s.left <= head.x <= s.right and s.top - 4*s.space <= head.y <= s.bottom + 4*s.space]
        return eligible[0] if len(eligible) == 1 else None

    owners = {head: owner(head) for head in heads}

    def match(head, staff):
        row = (staff.bottom - head.y)*2/staff.space
        if abs(row - round(row)) > .35:
            return None
        clefs = [g for g in glyphs if g.char in CLEFS and staff.left-4*staff.space <= g.left < head.left
                 and staff.top-2*staff.space <= g.y <= staff.bottom+2*staff.space]
        if len(clefs) != 1 or CLEFS[clefs[0].char] not in CLEF_BASE:
            return None
        octave, step = CLEF_BASE[CLEFS[clefs[0].char]]
        level = 7*octave + step + round(row)
        options = [n for n in notes if n.note.findtext('type') in HEAD_TYPES[head.char] and n.row == round(row)
                   and n.note.findtext('pitch/step') == STEPS[level % 7] and n.note.findtext('pitch/octave') == str(level // 7)
                   and abs(n.x - head.x) < 2.6*staff.space and abs(n.y - head.y) < 1.7*staff.space]
        return options[0] if len(options) == 1 else None

    at_head = defaultdict(list)
    marks = [g for g in glyphs if g.char in ACCIDENTALS and g.origin_y is not None]
    for mark in marks:
        for head in heads:
            staff = owners[head]
            if staff and .04*staff.space < head.left - mark.right < 2.4*staff.space and abs(mark.origin_y - head.y) < .22*staff.space:
                at_head[head].append(mark)
    evidence = []
    for head, attached in at_head.items():
        if len(attached) != 1 or attached[0].char not in SIGNS:
            continue
        mark = attached[0]
        if any(mark in signs for other, signs in at_head.items() if other != head):
            continue
        staff = owners[head]
        if not staff or not (before := match(head, staff)):
            continue
        value, sign = SIGNS[mark.char]
        node = before.note
        # Do not change one half of an existing incoming tie in isolation.
        if node.find("tie[@type='stop']") is not None or node.find('.//tied[@type="stop"]') is not None:
            continue
        s = staff.space
        links = [a for a in arcs if -.05*s < a.left - head.right < .5*s and abs(a.y - head.y) < .25*s
                 and .25*s < abs(a.bow) < 3*s and a.right < staff.right]
        after = None
        if len(links) == 1:
            arc = links[0]
            ends = [g for g in heads if g.x > head.x and -.05*s < g.left - arc.right < .5*s and abs(g.y-head.y) < .18*s]
            if len(ends) == 1 and not at_head.get(ends[0]) and owners[ends[0]] is staff:
                other = match(ends[0], staff)
                if (other and before.part is other.part and other.bar == before.bar + 1 and other.beat == 0
                        and before.meter == before.beat + before.duration
                        and other.note.findtext('staff', '1') == node.findtext('staff', '1')
                        and not any(g.x > head.x and g.x < ends[0].x and abs(g.y-head.y) < .18*s for g in heads)):
                    after = other.note
        if node.find("tie[@type='start']") is not None and after is None:
            continue
        # On a verified arc with no printed sign at the destination, homr
        # sometimes puts the double sign on the continuation instead. Accept
        # only an exact match in BOTH spelling and pitch. A conflicting sign
        # remains a reason to leave the entire pair untouched.
        repeated = after is not None and after.find('accidental') is not None
        if repeated and (after.findtext('accidental') != sign or after.findtext('pitch/alter') != str(value)):
            continue
        if after is not None and after.find("tie[@type='start']") is not None:
            continue  # a longer chain needs evidence for every continuation
        changed = node.findtext('pitch/alter', '0') != str(value) or node.findtext('accidental') != sign
        if changed:
            _alter(node, value, False)
            acc = node.find('accidental')
            if acc is None:
                acc = ET.Element('accidental')
                node.insert(next((i for i, c in enumerate(node) if c.tag in ('time-modification', 'stem', 'notehead', 'staff', 'beam', 'notations', 'lyric')), len(node)), acc)
            acc.text = sign
        tie_changed = False
        if after is not None:
            tie_changed = (repeated or after.findtext('pitch/alter', '0') != str(value) or node.find("tie[@type='start']") is None
                           or after.find("tie[@type='stop']") is None)
            _alter(after, value, repeated)
            _tie(node, 'start')
            _tie(after, 'stop')
            if node.findtext('voice', '1') != after.findtext('voice', '1') and node.get('id') and after.get('id'):
                # homr can renumber a chord's lane at the next bar. Give the
                # two tied elements distinct XML IDs referring to this pair.
                for elem, end in ((node, 'start'), (after, 'stop')):
                    mark = elem.find(f"notations/tied[@type='{end}']")
                    ident = f"coro-optical-{node.get('id')}-{end}"
                    if mark.get('id') != ident:
                        mark.set('id', ident)
                        tie_changed = True
        if changed or tie_changed:
            evidence.append({'note': node.get('id'), 'reason': 'printed-double-accidental', 'alter': value,
                             **({'tieStop': after.get('id')} if after is not None else {})})
    return (ET.tostring(root, encoding='unicode'), evidence) if evidence else (xml, [])


def apply_double_accidentals(xml, document, page_number, size):
    glyphs, rows, _, _ = read_page(document, page_number)
    if not any(g.char in SIGNS for g in glyphs):
        return xml, []
    page = document[page_number - 1]
    try:
        if page.get_rotation() != 0:
            return xml, []
        w, h = page.get_size()
        return _repair(xml, glyphs, staff_boxes(rows), _arcs(page), (w / size[0], h / size[1]))
    finally:
        page.close()
