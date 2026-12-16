"""Reconcile homr note pairs against printed ties in vector scores."""
from __future__ import annotations

from collections import defaultdict
from ctypes import byref, c_float, c_int
from dataclasses import dataclass
from fractions import Fraction
from xml.etree import ElementTree as ET

from .omr_text import note_position, parse_keep_comments


@dataclass(frozen=True)
class Staff:
    left: float
    right: float
    bottom: float
    space: float


@dataclass(frozen=True)
class Arc:
    left: float
    right: float
    y: float
    bow: float  # signed height of the control points, in page coordinates


@dataclass(frozen=True)
class Head:
    x: float
    y: float
    hollow: bool


@dataclass
class Engraving:
    staves: list[Staff]
    arcs: list[Arc]
    heads: list[Head]
    ink: list[tuple[float, float, float, float]]

    def locate(self, note, clef_bottom, peers=()):
        pos = note_position(note)
        if pos is None or clef_bottom is None:
            return None
        pitch = note.find('pitch')
        level = int(pitch.findtext('octave')) * 7 + 'CDEFGAB'.index(pitch.findtext('step'))
        hollow = note.findtext('type') in ('half', 'whole', 'breve')
        matches = []
        column = peers[0] if peers else None
        if column and any(p.staff != column.staff or abs(p.head.x - column.head.x) > 1.3 * column.staff.space for p in peers):
            return None
        for staff in self.staves:
            s = staff.space
            y = staff.bottom - (level - clef_bottom) * s / 2
            if not staff.left <= pos[0] <= staff.right:
                continue
            if column:
                if staff != column.staff or abs(pos[0] - column.head.x) > 2.9 * s:
                    continue
                x, tolerance = column.head.x, 1.3 * s
            else:
                if abs(pos[1] - y) > 1.7 * s:
                    continue
                x, tolerance = pos[0], 2.9 * s
            for head in self.heads:
                if head.hollow == hollow and abs(head.y - y) < .19 * s and abs(head.x - x) < tolerance:
                    matches.append((abs(head.x - x) / s, head, staff))
        matches.sort(key=lambda hit: hit[0])
        if not matches or len(matches) > 1 and matches[1][0] - matches[0][0] < .35:
            return None
        _, head, staff = matches[0]
        return Anchor(self, head, staff)

    def clear_accidental_slot(self, anchor, symbol):
        """Overlapping staves can put the neighbouring head's accidental in this column."""
        ordinate = {'natural': .5, 'sharp': .5, 'flat': .73}.get(symbol)
        if ordinate is None:
            return False
        head, s = anchor.head, anchor.staff.space
        for left, top, right, bottom in self.ink:
            if not head.x - 2.5*s <= right <= head.x - .30*s or not top - .2*s <= head.y <= bottom + .2*s:
                continue
            if right - left > 2.5*s or not 1.1*s <= bottom - top <= 4.5*s:
                continue
            if right - left < .13*s and min(abs(top-head.y), abs(bottom-head.y)) < .35*s:
                continue  # the head's own vertical stem
            mark_y = top + ordinate * (bottom - top)
            if abs(mark_y - head.y) < .44*s:
                return False
            # An unfamiliar shape near the note makes absence inconclusive. Only
            # discount it when its pitch centre belongs to another printed head.
            if not any(abs(other.x - head.x) < .65*s and abs(other.y - mark_y) < .3*s for other in self.heads):
                return False
        return True


def _staff_groups(lines):
    staves = []
    for (left, right), rows in lines.items():
        ys = sorted(set(rows))
        i = 0
        while i + 4 < len(ys):
            five = ys[i:i + 5]
            s = (five[-1] - five[0]) / 4
            if s > 0 and right - left > 12*s and all(abs(b - a - s) < .07*s for a, b in zip(five, five[1:])):
                staves.append(Staff(left, right, five[-1], s))
                i += 5
            else:
                i += 1
    return staves


def _level_arc(points):
    a, b, c, d, e, f, g, h = points
    width = d[0] - a[0]
    bow = (b[1] + c[1]) / 2 - a[1]
    if width <= 0 or abs(bow) < 1e-4 or a != h or d != e:
        return None
    if abs(d[1] - a[1]) > .10*abs(bow) or abs(b[1] - c[1]) > .10*abs(bow):
        return None
    if not (.15 < (b[0] - a[0])/width < .4 and .60 < (c[0] - a[0])/width < .85):
        return None
    if abs(b[0] - g[0]) > .04*width or abs(c[0] - f[0]) > .04*width:
        return None
    inner = (f[1] + g[1]) / 2 - a[1]
    if not .55 < inner/bow < 1.65:
        return None
    return Arc(a[0], d[0], a[1], bow)


def read_engraving(document, page_number, size):
    from pypdfium2 import raw

    page = document[page_number - 1]
    lines, heads, arcs, ink = defaultdict(list), [], [], []
    try:
        x0, y0, x1, y1 = page.get_mediabox()
        sx, sy = size[0]/(x1 - x0), size[1]/(y1 - y0)
        if page.get_rotation() != 0:
            return Engraving([], [], [], [])
        for obj in page.get_objects(max_depth=1):
            l, b, r, t = obj.get_bounds()
            left, top, right, bottom = (l-x0)*sx, (y1-t)*sy, (r-x0)*sx, (y1-b)*sy
            if obj.type in (raw.FPDF_PAGEOBJ_IMAGE, raw.FPDF_PAGEOBJ_FORM):
                # Raster or nested music glyphs cannot establish absence of ink.
                return Engraving([], [], [], [])
            if obj.type != raw.FPDF_PAGEOBJ_PATH:
                if obj.type == raw.FPDF_PAGEOBJ_TEXT:
                    ink.append((left, top, right, bottom))
                continue
            n = raw.FPDFPath_CountSegments(obj)
            fill, stroke = c_int(), c_int()
            raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke))
            if n == 2 and stroke.value and right-left > size[0]*.2 and bottom-top < .008*(right-left):
                lines[round(left), round(right)].append((top+bottom)/2)
            if not fill.value:
                continue
            ink.append((left, top, right, bottom))
            if not (n in (7, 8) or 12 <= n <= 100 and bottom > top and 1.05 < (right-left)/(bottom-top) < 2.5):
                continue
            segs = [raw.FPDFPath_GetPathSegment(obj, j) for j in range(n)]
            kinds = [raw.FPDFPathSegment_GetType(seg) for seg in segs]
            move, curve, line = raw.FPDF_SEGMENT_MOVETO, raw.FPDF_SEGMENT_BEZIERTO, raw.FPDF_SEGMENT_LINETO
            if kinds == [move, curve, curve, curve, line, curve, curve, curve]:
                points = []
                for seg in segs:
                    x, y = c_float(), c_float()
                    raw.FPDFPathSegment_GetPoint(seg, byref(x), byref(y))
                    px, py = obj.get_matrix().on_point(x.value, y.value)
                    points.append(((px-x0)*sx, (y1-py)*sy))
                arc = _level_arc(points)
                if arc:
                    arcs.append(arc)
            elif bottom > top and 1.05 < (right-left)/(bottom-top) < 2.5:
                hollow = kinds.count(move) == 2 and kinds.count(curve) >= 12
                if hollow or kinds == [move] + [curve]*6:
                    heads.append(Head((left+right)/2, (top+bottom)/2, hollow))
        return Engraving(_staff_groups(lines), arcs, heads, ink)
    finally:
        page.close()


@dataclass
class Anchor:
    page: Engraving
    head: Head
    staff: Staff
    chord: bool = False

    def arcs_at(self, start, system_break):
        s, head = self.staff.space, self.head
        # A tie leaves the side of the head. The continuation at a new
        # system ends over the centre. A chord's other pitches stay separate.
        for arc in self.page.arcs:
            if not .35 < abs(arc.bow)/s < 1.4:
                continue
            offset = (arc.y - head.y)/s
            if offset * arc.bow <= 0:
                continue
            dx = (arc.left - head.x if start else head.x - arc.right) / s
            continuation = system_break and not start
            crown = .4 < abs(offset) < 1.05 and abs(dx - (0 if continuation else .4)) < .27
            # On stacked notes the tie can attach lower, at the side of the oval.
            flank = self.chord and abs(abs(offset) - .4) < .14 and abs(dx - (0 if continuation else .8)) < .24
            if crown or flank:
                yield arc


def printed_tie(a, b, system_break):
    if system_break:
        ends = [arc for arc in a.arcs_at(True, True) if abs(arc.right - a.staff.right) < 1.35 * a.staff.space]
        starts = list(b.arcs_at(False, True))
        return len(ends) == len(starts) == 1 and ends[0].bow * starts[0].bow > 0
    if a.page is not b.page or a.staff != b.staff or a.head.x >= b.head.x:
        return False
    return len(set(a.arcs_at(True, False)).intersection(b.arcs_at(False, False))) == 1


def _tie(note, kind):
    if not any(el.get('type') == kind for el in note.findall('tie')):
        pos = list(note).index(note.find('duration')) + 1
        if kind == 'start' and note.find("tie[@type='stop']") is not None:
            pos = list(note).index(note.find("tie[@type='stop']")) + 1
        note.insert(pos, ET.Element('tie', type=kind))
    notations = note.find('notations')
    if notations is None:
        notations = ET.Element('notations')
        note.insert(next((i for i, e in enumerate(note) if e.tag in ('lyric', 'play', 'listen')), len(note)), notations)
    if not any(el.get('type') == kind for el in notations.findall('tied')):
        ET.SubElement(notations, 'tied', type=kind)


def _alter(note, value, remove_sign):
    pitch = note.find('pitch')
    alter = pitch.find('alter')
    if value:
        if alter is None:
            alter = ET.Element('alter')
            pitch.insert(list(pitch).index(pitch.find('octave')), alter)
        alter.text = str(value)
    elif alter is not None:
        pitch.remove(alter)
    if remove_sign and note.find('accidental') is not None:
        note.remove(note.find('accidental'))


@dataclass
class WrittenNote:
    xml: ET.Element
    measure: int
    system: tuple
    start: Fraction
    end: Fraction
    length: Fraction | None
    key_alter: int | None
    anchor: Anchor | None


def _join(a, b):
    if a.anchor is None or b.anchor is None or not printed_tie(a.anchor, b.anchor, a.system != b.system):
        return
    start, stop = a.xml, b.xml
    p = Fraction(start.findtext('pitch/alter', '0'))
    q = Fraction(stop.findtext('pitch/alter', '0'))
    if p.denominator != 1 or q.denominator != 1:
        return
    sign = start.findtext('accidental')
    # Only reset to the written key at a bar's first attack, with a positively
    # registered printed tie and a clear accidental slot at that pitch.
    revise = (a.start == 0 and a.key_alter is not None and p != a.key_alter
              and a.anchor.page.clear_accidental_slot(a.anchor, sign))
    value = a.key_alter if revise else p
    stop_sign = stop.findtext('accidental')
    clear_stop = stop_sign is not None and b.anchor.page.clear_accidental_slot(b.anchor, stop_sign)
    if q != value:
        sign_to_check = stop_sign or {-1: 'flat', 0: 'natural', 1: 'sharp'}.get(q)
        if not b.anchor.page.clear_accidental_slot(b.anchor, sign_to_check):
            return
    tied = any(e.get('type') == 'start' for e in start.findall('tie')) and any(e.get('type') == 'stop' for e in stop.findall('tie'))
    if tied and not revise and q == value:
        return
    if revise:
        _alter(start, value, True)
    if q != value or clear_stop:
        _alter(stop, value, clear_stop)
    _tie(start, 'start')
    _tie(stop, 'stop')
    return {'start': start.get('id'), 'stop': stop.get('id'), 'pitchChanged': p != value or q != value}


def _meter(attributes, inherited):
    beats = attributes.findtext('time/beats', '')
    unit = attributes.findtext('time/beat-type', '')
    if beats.isdigit() and unit.isdigit() and int(unit):
        return Fraction(4 * int(beats), int(unit))
    return None if attributes.find('time') is not None else inherited


def _clef_bottom(clef):
    reference = {'G': 32, 'F': 24, 'C': 28}.get(clef.findtext('sign'))
    line = clef.findtext('line', '')
    if reference is None or not line.isdigit():
        return None
    return reference + 7 * int(clef.findtext('clef-octave-change', '0')) - 2 * (int(line) - 1)


def _key_alter(fifths, step):
    if fifths is None or abs(fifths) > 7:
        return None
    return int(step in 'FCGDAEB'[:max(0, fifths)]) - int(step in 'BEADGCF'[:max(0, -fifths)])


def _chord_peers(measure):
    groups = []
    current = []
    for el in measure:
        if el.tag in ('backup', 'forward', 'attributes'):
            current = []
        if el.tag != 'note':
            continue
        if el.find('chord') is None or not current:
            current = []
            groups.append(current)
        current.append(el)
    peers = {}
    for group in groups:
        if len(group) < 2:
            continue
        lanes = defaultdict(list)
        for el in group:
            if el.find('pitch') is not None and el.find('grace') is None:
                lanes[el.findtext('staff', '1'), el.findtext('voice', '1')].append(el)
        for lane in lanes.values():
            if len(lane) > 1:
                for el in lane:
                    peers[el] = lane
    return peers


def _written_notes(part, page_number, base, geometry, score_meters):
    clefs, keys = {}, {}
    divisions, meter, system = Fraction(1), None, 0
    for index, measure in enumerate(part.findall('measure')):
        if measure.find("print[@new-system='yes']") is not None:
            system += 1
        cursor = onset = Fraction(0)
        peers = _chord_peers(measure) if geometry else {}
        anchors = {}
        for el in measure:
            if el.tag == 'attributes':
                divisions = Fraction(el.findtext('divisions', str(divisions)))
                meter = _meter(el, meter)
                for key in el.findall('key'):
                    val = key.findtext('fifths')
                    keys[key.get('number')] = int(val) if val is not None else None
                for clef in el.findall('clef'):
                    clefs[clef.get('number', '1')] = _clef_bottom(clef)
                continue
            if el.tag in ('backup', 'forward'):
                offset = Fraction(el.findtext('duration', '0')) / divisions
                cursor += offset if el.tag == 'forward' else -offset
                continue
            if el.tag != 'note' or el.find('grace') is not None:
                continue
            duration = Fraction(el.findtext('duration', '0')) / divisions
            if el.find('chord') is None:
                onset = cursor
                cursor += duration
            if el.find('pitch') is None or duration <= 0:
                continue
            step = el.findtext('pitch/step')
            staff = el.findtext('staff', '1')
            lane = (staff, el.findtext('voice', '1'), step, el.findtext('pitch/octave'))
            if geometry and el not in anchors:
                group = peers.get(el, [el])
                bottom = clefs.get(staff)
                anchors.update((member, geometry.locate(member, bottom)) for member in group)
                if len(group) > 1:
                    # A misplaced attention point can miss a ledger position. The other
                    # chord members establish the column; the printed head must still exist.
                    confirmed = [anchors[member] for member in group if anchors[member]]
                    for member in group:
                        if not anchors[member] and confirmed:
                            anchors[member] = geometry.locate(member, bottom, confirmed)
                        if anchors[member]:
                            anchors[member].chord = True
            yield lane, WrittenNote(el, base + index, (page_number, system), onset, onset + duration,
                                    meter or score_meters.get(index), _key_alter(keys.get(staff, keys.get(None)), step),
                                    anchors.get(el))


def apply_printed_ties(pages):
    """Process ordered (document page, labelled XML, geometry) triples, without MIDI input."""
    results, previous, touched = [], {}, set()
    base, last_page, part_count, shared_meter = 0, None, None, None
    for number, xml, geometry in pages:
        root = parse_keep_comments(xml)
        parts = root.findall('part')
        if last_page != number - 1 or part_count != len(parts):
            previous.clear()
            shared_meter = None
        last_page, part_count = number, len(parts)
        score_meters = {}
        for index, measure in enumerate(parts[0].findall('measure') if parts else []):
            for attributes in measure.findall('attributes'):
                shared_meter = _meter(attributes, shared_meter)
            score_meters[index] = shared_meter
        evidence = []
        for pi, part in enumerate(parts):
            for lane, note in _written_notes(part, number, base, geometry, score_meters):
                before = previous.get((pi, lane))
                previous[pi, lane] = note
                if before is None:
                    continue
                same_bar = note.measure == before.measure and note.start == before.end
                next_bar = note.measure == before.measure + 1 and note.start == 0 and before.end == before.length
                if same_bar or next_bar:
                    correction = _join(before, note)
                    if correction:
                        touched.update((before.system[0], number))
                        evidence.append(correction)
        results.append((number, root, xml, evidence))
        base += max((len(p.findall('measure')) for p in parts), default=0)
    return [(ET.tostring(root, encoding='unicode') if number in touched else original, evidence)
            for number, root, original, evidence in results]
