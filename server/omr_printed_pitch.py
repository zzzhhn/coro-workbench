"""Repair sounding pitches backed by printed vector accidentals and ledger lines."""
from __future__ import annotations

from collections import defaultdict
from ctypes import byref, c_float, c_int
from dataclasses import dataclass
from xml.etree import ElementTree as ET

from .omr_text import note_position, parse_keep_comments
from .omr_ties import Anchor, Engraving, _alter, _clef_bottom, _key_alter


STEPS = 'CDEFGAB'


@dataclass(frozen=True)
class Box:
    left: float
    top: float
    right: float
    bottom: float

    @property
    def width(self):
        return self.right - self.left

    @property
    def height(self):
        return self.bottom - self.top

    @property
    def x(self):
        return (self.left + self.right) / 2

    @property
    def y(self):
        return (self.top + self.bottom) / 2

    def contains(self, other):
        return (self.left < other.left < other.right < self.right
                and self.top < other.top < other.bottom < self.bottom)


def _bounds(points):
    xs, ys = zip(*points)
    return Box(min(xs), min(ys), max(xs), max(ys))


def _is_natural(box, outlines):
    # A natural has two upright strokes joined by slanted crossbars. The
    # quadrilateral aperture distinguishes it from a flat and a sharp.
    if not .16 < box.width / box.height < .36 or sorted(map(len, outlines)) != [4, 8]:
        return False
    outer, inner = sorted(outlines, key=len, reverse=True)
    upright = [(0, 0), (0, .77), (.82, .71), (.82, 1),
               (1, 1), (1, .23), (.18, .30), (.18, 0)]
    aperture = [(.82, .35), (.82, .61), (.18, .66), (.18, .40)]

    def fits(contour, shape):
        points = [((x-box.left)/box.width, (y-box.top)/box.height) for x, y in contour]
        return all(sum(abs(x-a) < .12 and abs(y-b) < .11 for a, b in points) == 1
                   for x, y in shape)

    return fits(outer, upright) and fits(inner, aperture)


def _is_8vb(box, outlines):
    """An outlined 8 with two counters, followed by a v and a one-counter b."""
    if len(outlines) != 6 or not 1.05 < box.width / box.height < 2.05:
        return False
    contours = [_bounds(points) for points in outlines]
    glyphs = sorted([c for c in contours if not any(other.contains(c) for other in contours)],
                    key=lambda c: c.left)
    if len(glyphs) != 3:
        return False
    eight, vee, bee = glyphs
    counters = [[hole for hole in contours if glyph.contains(hole)] for glyph in glyphs]
    if [len(holes) for holes in counters] != [2, 0, 1]:
        return False
    upper, lower = sorted(counters[0], key=lambda hole: hole.top)
    hole, = counters[2]
    vee_points = outlines[contours.index(vee)]
    vee_tip = [x for x, y in vee_points if y > vee.bottom - .10*vee.height]
    return (eight.height > 1.5*vee.height and bee.height > 1.3*vee.height
            and abs(vee.bottom - bee.bottom) < .12*box.height
            and max(abs(eight.right - vee.left), abs(vee.right - bee.left)) < .13*box.width
            and lower.top > upper.bottom and all(.32*eight.width < h.width < .82*eight.width
                                                 for h in (upper, lower))
            and hole.y > bee.y and .30*bee.width < hole.width < .74*bee.width
            and all(vee.left + .14*vee.width < x < vee.right - .18*vee.width for x in vee_tip))


@dataclass
class Marks:
    naturals: list[Box]
    lower_octaves: list[Box]
    rules: list[Box]


def _read_marks(document, page_number, size):
    from pypdfium2 import raw

    page = document[page_number - 1]
    marks = Marks([], [], [])
    try:
        x0, y0, x1, y1 = page.get_mediabox()
        sx, sy = size[0] / (x1-x0), size[1] / (y1-y0)
        for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH], max_depth=1):
            count = raw.FPDFPath_CountSegments(obj)
            if count not in (2, 12, 14) and not 60 <= count <= 450:
                continue
            fill, stroke = c_int(), c_int()
            if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)):
                continue
            l, b, r, t = obj.get_bounds()
            box = Box((l-x0)*sx, (y1-t)*sy, (r-x0)*sx, (y1-b)*sy)
            if count == 2 and stroke.value and box.width > 3*box.height:
                marks.rules.append(box)
            if not fill.value or stroke.value or count == 2 or box.height <= 0:
                continue
            ratio = box.width / box.height
            if count <= 14 and not .16 < ratio < .36 or count > 14 and not 1.05 < ratio < 2.05:
                continue
            outlines, curves = [], 0
            matrix = obj.get_matrix()
            for i in range(count):
                seg = raw.FPDFPath_GetPathSegment(obj, i)
                kind = raw.FPDFPathSegment_GetType(seg)
                x, y = c_float(), c_float()
                raw.FPDFPathSegment_GetPoint(seg, byref(x), byref(y))
                px, py = matrix.on_point(x.value, y.value)
                if kind == raw.FPDF_SEGMENT_MOVETO:
                    outlines.append([])
                if kind == raw.FPDF_SEGMENT_BEZIERTO:
                    curves += 1
                if outlines:
                    outlines[-1].append(((px-x0)*sx, (y1-py)*sy))
            outlines = [path[:-1] if path[-1] == path[0] else path for path in outlines]
            if not curves and _is_natural(box, outlines):
                marks.naturals.append(box)
            elif curves and _is_8vb(box, outlines):
                marks.lower_octaves.append(box)
        return marks
    finally:
        page.close()


def _pitch(note):
    step = note.findtext('pitch/step', '')
    octave = note.findtext('pitch/octave', '')
    if step in STEPS and len(step) == 1 and octave.isdigit():
        return int(octave)*7 + STEPS.index(step)
    return None


@dataclass
class Note:
    element: ET.Element
    level: int
    clef: int | None
    fifths: int | None
    anchor: Anchor | None


def _chords(part, engraving):
    clefs, keys = {}, {}
    for measure in part.findall('measure'):
        chord = []
        for e in measure:
            if e.tag == 'note' and e.find('chord') is not None:
                if chord:
                    chord.append(e)
                continue
            if chord:
                yield _notes(chord, clefs, keys, engraving)
                chord = []
            if e.tag == 'note':
                chord.append(e)
            if e.tag == 'attributes':
                for key in e.findall('key'):
                    val = key.findtext('fifths')
                    keys[key.get('number')] = int(val) if val is not None else None
                for clef in e.findall('clef'):
                    clefs[clef.get('number', '1')] = _clef_bottom(clef)
        if chord:
            yield _notes(chord, clefs, keys, engraving)


def _notes(chord, clefs, keys, engraving):
    result = []
    for e in chord:
        staff = e.findtext('staff', '1')
        clef, level = clefs.get(staff), _pitch(e)
        if level is None or e.find('grace') is not None:
            continue
        result.append(Note(e, level, clef, keys.get(staff, keys.get(None)), engraving.locate(e, clef)))
    return result


def _natural_for_head(mark, anchor):
    head, s = anchor.head, anchor.staff.space
    if not (.65 < (head.x - mark.right)/s < 2.45 and abs(head.y - mark.y) < .22*s
            and 2.1*s < mark.height < 3.45*s):
        return False
    return not any(mark.right + .4*s < other.x < head.x - .32*s
                   and abs(other.y - mark.y) < .22*s for other in anchor.page.heads)


def _octave_for_head(mark, anchor, rules):
    h, s = anchor.head, anchor.staff.space
    if not (1.5*s < mark.height < 3.25*s and abs(mark.x - h.x) < .60*s
            and -.05 < (h.y - mark.bottom)/s < 1.25):
        return False
    # A continuing horizontal rule can make the marking span other notes.
    return not any(mark.x < rule.left < mark.right + 1.8*s
                   and mark.right + .5*s < rule.right
                   and mark.top - .4*s < rule.y < mark.bottom + .15*s for rule in rules)


def _ledger_head(chord, engraving, rules):
    missing = [n for n in chord if n.anchor is None]
    known = [n.anchor for n in chord if n.anchor is not None]
    if len(missing) != 1 or not known:
        return None
    note = missing[0]
    if note.clef is None or note.element.find('accidental') is not None:
        return None
    if len({(n.element.findtext('staff', '1'), n.element.findtext('voice', '1')) for n in chord}) != 1:
        return None
    staff = known[0].staff
    s, x = staff.space, known[0].head.x
    if any(a.staff != staff or abs(a.head.x - x) > .32*s for a in known):
        return None
    pos = note_position(note.element)
    if pos is None or abs(note.level-note.clef-4) < 12:
        return None
    if note.element.findtext('pitch/alter', '0') != '0':
        return None
    hollow = note.element.findtext('type') in ('half', 'whole', 'breve')
    candidates = []
    for head in engraving.heads:
        if head.hollow != hollow or abs(head.x - x) > .32*s or abs(head.y - pos[1]) > 2.5*s:
            continue
        if any(head == a.head for a in known):
            continue
        row = 2 * (staff.bottom-head.y) / s
        level = note.clef + round(row)
        if abs(row-round(row)) > .20 or not 1 <= abs(level-note.level) <= 3:
            continue
        # Distant heads on an actual ledger line already have an unambiguous
        # pitch spelling. Require a run of aligned rules from the staff out.
        offset = level - note.clef
        if offset % 2 or -5 < offset < 13:
            continue
        direction = 2 if offset > 8 else -2
        rows = range(8 + direction if offset > 8 else direction, offset + direction, direction)
        if not all(any(rule.left < head.x - .45*s and rule.right > head.x + .45*s
                       and 1.15*s < rule.width < 3*s
                       and abs(rule.y - (staff.bottom-ledger*s/2)) < .11*s
                       for rule in rules) for ledger in rows):
            continue
        if any(_key_alter(note.fifths, STEPS[n % 7]) != 0 for n in (level, note.level)):
            continue
        # Marks taller than a flag/dot immediately to the left of the head
        # make its accidental uncertain, even when the ledger is clear.
        if any(head.x-2.5*s < r < head.x-.34*s and .16*s < r-l < 1.4*s
               and 1.35*s < b-t < 4*s and t-.20*s < head.y < b+.20*s
               for l, t, r, b in engraving.ink):
            continue
        candidates.append((note, level, head, staff))
    return candidates[0] if len(candidates) == 1 else None


def _tie_types(e):
    return {link.get('type') for link in e.findall('tie')}


def _same_printed_tie(before, after, engraving):
    a, level, h, staff = before
    b, other_level, k, other_staff = after
    s = staff.space
    if a.level != b.level or level != other_level or staff != other_staff or k.x - h.x < 2*s:
        return False
    return any(.2*s < arc.left-h.x < 1.1*s and .2*s < k.x-arc.right < 1.1*s
               and .25*s < abs(arc.y-h.y) < 1.1*s and (arc.y-h.y) * arc.bow > 0
               for arc in engraving.arcs)


def _set_level(note, level, reason):
    pitch = note.element.find('pitch')
    pitch.find('step').text = STEPS[level % 7]
    pitch.find('octave').text = str(level // 7)
    return {'note': note.element.get('id'), 'reason': reason}


def _apply_marks(xml, engraving, marks):
    root = parse_keep_comments(xml)
    evidence = []
    for part in root.findall('part'):
        # Avoid a second transposition when the engine already authored a shift.
        has_octave_shift = part.find('.//octave-shift') is not None
        pending = defaultdict(list)
        for chord in _chords(part, engraving):
            for note in chord:
                e = note.element
                if note.anchor and e.findtext('pitch/alter', '0') != '0':
                    matches = [m for m in marks.naturals if _natural_for_head(m, note.anchor)]
                    if len(matches) == 1:
                        _alter(e, 0, False)
                        accidental = e.find('accidental')
                        if accidental is None:
                            accidental = ET.Element('accidental')
                            after = ('time-modification', 'stem', 'notehead', 'notehead-text',
                                     'staff', 'beam', 'notations', 'lyric', 'play', 'listen')
                            e.insert(next((i for i, child in enumerate(e) if child.tag in after), len(e)), accidental)
                        accidental.text = 'natural'
                        evidence.append({'note': e.get('id'), 'reason': 'printed-natural'})
            if len(chord) == 1 and not has_octave_shift:
                note, = chord
                if (note.anchor and not _tie_types(note.element)
                        and sum(_octave_for_head(m, note.anchor, marks.rules) for m in marks.lower_octaves) == 1
                        and note.level >= 7):
                    evidence.append(_set_level(note, note.level-7, 'printed-8vb'))
            correction = _ledger_head(chord, engraving, marks.rules)
            if correction is None:
                continue
            note, level, _, _ = correction
            ties = _tie_types(note.element)
            if not ties:
                evidence.append(_set_level(note, level, 'printed-ledger'))
                continue
            key = (note.element.findtext('staff', '1'), note.element.findtext('voice', '1'), note.level)
            if ties == {'start'}:
                pending[key].append(correction)
            elif ties == {'stop'}:
                matches = [other for other in pending.pop(key, []) if _same_printed_tie(other, correction, engraving)]
                if len(matches) == 1:
                    evidence.append(_set_level(matches[0][0], level, 'printed-ledger'))
                    evidence.append(_set_level(note, level, 'printed-ledger'))
    return (ET.tostring(root, encoding='unicode'), evidence) if evidence else (xml, [])


def apply_printed_pitch(xml, document, page_number, size, engraving: Engraving | None):
    """Return page MusicXML and the note IDs supported by printed pitch evidence."""
    if engraving is None or not engraving.staves or not engraving.heads:
        return xml, []
    return _apply_marks(xml, engraving, _read_marks(document, page_number, size))
