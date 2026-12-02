"""Restore beamed tuplets where a vector score supplies the ratio and written rhythm."""
from __future__ import annotations

from collections import defaultdict
from ctypes import byref, c_float, c_int
from dataclasses import dataclass
from fractions import Fraction
from math import lcm
import re
from statistics import median
from xml.etree import ElementTree as ET

from .omr_text import note_position, parse_keep_comments
from .omr_text_extract import pdf_page_boxes


@dataclass(frozen=True)
class Beam:
    left: float
    right: float
    y_left: float
    y_right: float
    thickness: float

    def y_at(self, x: float) -> float:
        return self.y_left + (self.y_right - self.y_left) * (x - self.left) / (self.right - self.left)


# Stem x, head-end y, and the number of crossing beams.
Stem = tuple[float, float, int]


@dataclass(frozen=True)
class PrintedGroup:
    actual: int
    normal: int
    stems: tuple[Stem, ...]
    scale: float
    bracket: bool
    leading: tuple[Stem, ...] = ()
    trailing: tuple[Stem, ...] = ()
    full_beam_types: tuple[tuple[str, ...], ...] = ()


@dataclass(frozen=True)
class MatchedGroup:
    printed: PrintedGroup
    events: list[list[ET.Element]]
    full_beam: bool = False

    def rhythm(self):
        group = self.printed
        leading = group.leading if self.full_beam else ()
        trailing = group.trailing if self.full_beam else ()
        start, stop = len(leading), len(leading) + len(group.stems)
        for i, (chord, (_, _, depth)) in enumerate(zip(self.events, (*leading, *group.stems, *trailing))):
            is_tuplet = start <= i < stop
            length = Fraction(group.normal, group.actual * 2**depth) if is_tuplet else Fraction(1, 2**depth)
            yield chord, depth, length, is_tuplet


def _geometry(page, size):
    from pypdfium2 import raw

    width, height = page.get_size()
    sx, sy = size[0] / width, size[1] / height
    beams, stems, brackets = [], [], []
    for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH], max_depth=1):
        count = raw.FPDFPath_CountSegments(obj)
        if not 2 <= count <= 8:
            continue
        fill, stroke = c_int(), c_int()
        raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke))
        matrix = obj.get_matrix()
        points = []
        for i in range(count):
            seg = raw.FPDFPath_GetPathSegment(obj, i)
            if raw.FPDFPathSegment_GetType(seg) == raw.FPDF_SEGMENT_BEZIERTO:
                break
            a, b = c_float(), c_float()
            raw.FPDFPathSegment_GetPoint(seg, byref(a), byref(b))
            x, y = matrix.on_point(a.value, b.value)
            points.append((x * sx, (height - y) * sy))
        if len(points) != count:
            continue
        xs, ys = zip(*points)
        left, right, top, bottom = min(xs), max(xs), min(ys), max(ys)
        w, h = right - left, bottom - top
        if h > 12 * w and (fill.value or count == 2 and stroke.value):
            stems.append(((left + right) / 2, top, bottom))
            continue
        if w <= 0:
            continue
        if fill.value and count in (4, 5):
            ends = sorted(set(points))
            if len(ends) != 4 or ends[1][0] - left > .008 * w or right - ends[2][0] > .008 * w:
                continue
            yl = sorted([ends[0][1], ends[1][1]])
            yr = sorted([ends[2][1], ends[3][1]])
            thickness = yl[1] - yl[0]
            if 0 < thickness < .35 * w and abs(thickness - (yr[1] - yr[0])) < .1 * thickness:
                beams.append(Beam(left, right, sum(yl) / 2, sum(yr) / 2, thickness))
        elif stroke.value and count >= 4:
            a, b, c, d = points[0], points[1], points[-2], points[-1]
            # A printed bracket has two inward hooks; some engravers split the baseline at the digit.
            if (abs(a[0] - b[0]) < .01 * w and abs(c[0] - d[0]) < .01 * w
                    and (a[1] - b[1]) * (d[1] - c[1]) > 0 and abs(a[0] - d[0]) > .98 * w):
                brackets.append((left, right, (b[1] + c[1]) / 2))
    return beams, stems, brackets


_COMMON = {3: 2, 5: 4, 6: 4, 7: 4, 9: 8}
_TYPES = ('quarter', 'eighth', '16th', '32nd', '64th')


def _beam_stems(beam, beams, stems, scale):
    for x, top, bottom in sorted(stems):
        if not beam.left - .13 * scale <= x <= beam.right + .13 * scale:
            continue
        y = beam.y_at(x)
        if bottom - top < .85 * scale or not top - .13 * scale <= y <= bottom + .13 * scale:
            continue
        layers = [ribbon for ribbon in beams if .7 < ribbon.thickness / beam.thickness < 1.35
                  and ribbon.left - .13 * scale <= x <= ribbon.right + .13 * scale
                  and abs(ribbon.y_at(x) - y) < 1.95 * scale
                  and top - .13 * scale <= ribbon.y_at(x) <= bottom + .13 * scale]
        yield (x, top if y - top > bottom - y else bottom, len(layers)), layers


def _printed_beam_types(rows):
    levels = [sorted(layers, key=lambda ribbon: abs(ribbon.y_at(x) - y), reverse=True)
              for (x, y, _), layers in rows]
    for i, ((x, _, _), _) in enumerate(rows):
        labels = []
        for j, ribbon in enumerate(levels[i]):
            prev = i > 0 and j < len(levels[i - 1]) and levels[i - 1][j] == ribbon
            nxt = i + 1 < len(rows) and j < len(levels[i + 1]) and levels[i + 1][j] == ribbon
            labels.append('continue' if prev and nxt else 'end' if prev else 'begin' if nxt
                          else 'backward hook' if x - ribbon.left > ribbon.right - x else 'forward hook')
        yield tuple(labels)


def _printed_groups(boxes, beams, stems, brackets):
    for box in boxes:
        number = re.fullmatch(r'([2-9])(?::([2-9]))?', box['text'])
        if not number:
            continue
        actual = int(number[1])
        normal = int(number[2]) if number[2] else _COMMON.get(actual)
        if not normal or normal == actual:
            continue
        l, t, r, b = box['box']
        cx, cy, scale = (l + r) / 2, (t + b) / 2, b - t
        if scale <= 0:
            continue
        bracket = next(((a, z) for a, z, y in brackets if abs((a + z) / 2 - cx) < .65 * scale
                        and abs(y - cy) < .45 * scale and z - a > 1.6 * scale), None)
        possible = []
        for beam in beams:
            if not .16 * scale < beam.thickness < .65 * scale:
                continue
            distance = abs(beam.y_at(cx) - cy) / scale
            if bracket:
                if beam.left > bracket[0] + .95 * scale or beam.right < bracket[1] - .95 * scale or distance > 3.3:
                    continue
            elif abs((beam.left + beam.right) / 2 - cx) > .95 * scale or not .48 < distance < 1.9:
                continue
            possible.append((distance, beam))
        if not possible:
            continue
        _, beam = min(possible, key=lambda item: item[0])
        marked = [(stem, layers) for stem, layers in _beam_stems(beam, beams, stems, scale)
                  if not bracket or bracket[0] - .12 * scale <= stem[0] <= bracket[1] + .12 * scale]
        heads = tuple(stem for stem, _ in marked)
        if len(heads) < 2 or any(not 1 <= depth < len(_TYPES) for _, _, depth in heads):
            continue
        # The written lengths must add up to exactly 'actual' undotted binary units.
        unit = sum((Fraction(1, 2**depth) for _, _, depth in heads), Fraction()) / actual
        if unit.numerator != 1 or unit.denominator & (unit.denominator - 1):
            continue
        leading, trailing, beam_types = (), (), ()
        if bracket:
            x, y, _ = heads[0]
            shared = [ribbon for ribbon in marked[0][1] if all(ribbon in layers for _, layers in marked)]
            primary = max(shared, key=lambda ribbon: abs(ribbon.y_at(x) - y))
            primary_rows = list(_beam_stems(primary, beams, stems, scale))
            primary_heads = tuple(stem for stem, _ in primary_rows)
            before = tuple(stem for stem in primary_heads if stem[0] < bracket[0] - .12 * scale)
            after = tuple(stem for stem in primary_heads if stem[0] > bracket[1] + .12 * scale)
            if (before or after) and primary_heads == (*before, *heads, *after) and all(
                    1 <= depth < len(_TYPES) for _, _, depth in (*before, *after)):
                leading, trailing = before, after
                beam_types = tuple(_printed_beam_types(primary_rows))
        yield PrintedGroup(actual, normal, heads, scale, bracket is not None, leading, trailing, beam_types)


def _lanes(measure):
    lanes = defaultdict(list)
    for n in measure.findall('note'):
        lane = lanes[n.findtext('staff', '1'), n.findtext('voice', '1')]
        if n.find('chord') is not None and lane:
            lane[-1].append(n)
        else:
            lane.append([n])
    return lanes.values()


def _pitched_events(events):
    return all(note.find('pitch') is not None and note.find('grace') is None
               and note.find('dot') is None and note.find('time-modification') is None
               and note.find('duration') is not None
               for chord in events for note in chord)


def _position_errors(stem, chord, scale):
    x, y, _ = stem
    positions = (note_position(note) for note in chord)
    return [(abs(a - x) / scale, .75 * abs(b - y) / scale) for a, b in filter(None, positions)]


def _match_full_beam(group, lane, i, divisions):
    start = i - len(group.leading)
    stop = i + len(group.stems) + len(group.trailing)
    if not (group.leading or group.trailing) or start < 0 or stop > len(lane):
        return None
    events = lane[start:stop]
    if not _pitched_events(events):
        return None
    primary = ['begin', *(['continue'] * (len(events) - 2)), 'end']
    if (primary != [chord[0].findtext("beam[@number='1']") for chord in events]
            or primary != [levels[0] for levels in group.full_beam_types]):
        return None

    matched = MatchedGroup(group, events, full_beam=True)
    distances = []
    old_total, new_total = Fraction(), Fraction()
    adjusts_neighbor = False
    outliers = 0
    for index, (stem, timing) in enumerate(zip((*group.leading, *group.stems, *group.trailing), matched.rhythm())):
        chord, _, length, is_tuplet = timing
        old = Fraction(chord[0].findtext('duration')) / divisions
        written = chord[0].findtext('type')
        if written not in _TYPES or old != Fraction(1, 2**_TYPES.index(written)) or any(
                Fraction(note.findtext('duration')) / divisions != old for note in chord):
            return None
        old_total += old
        new_total += length
        adjusts_neighbor |= not is_tuplet and old != length
        # Keep both ends of the tuplet and all outside notes anchored in two dimensions.
        # One inner note may drift vertically if its x still agrees closely with the stem.
        inner = len(group.leading) < index < len(group.leading) + len(group.stems) - 1
        errors = [(x, y) for x, y in _position_errors(stem, chord, group.scale) if x < .95]
        distance = min((max(x, y) for x, y in errors), default=float('inf'))
        if distance >= 1.55:
            if not inner or outliers or not any(x < .45 and y < 2.25 for x, y in errors):
                return None
            outliers += 1
        distances.append(min(2, distance))
    if adjusts_neighbor and old_total == new_total and median(distances) < 1:
        return sum(distances) / len(events), matched
    return None


def _match(group, measures):
    hits = []
    count = len(group.stems)
    for measure, (lanes, divisions) in measures.items():
        for lane in lanes:
            for i in range(len(lane) - count + 1):
                events = lane[i:i + count]
                if not _pitched_events(events):
                    continue
                full_beam = _match_full_beam(group, lane, i, divisions)
                if full_beam:
                    score, matched = full_beam
                    hits.append((score, measure, matched))
                    continue
                distances = [min(map(max, _position_errors(stem, chord, group.scale)), default=float('inf'))
                             for stem, chord in zip(group.stems, events)]
                # A single interior homr imgpos can be an outlier: both endpoints and
                # the rest of the ordered run must still agree with independent stems.
                if (max(distances[0], distances[-1]) < 1.55 and median(distances) < 1
                        and sum(d > 1.55 for d in distances) <= count // 5):
                    hits.append((sum(min(2, d) for d in distances) / count, measure, MatchedGroup(group, events)))
    hits.sort(key=lambda hit: hit[0])
    return hits[0][1:] if hits and (len(hits) == 1 or hits[1][0] - hits[0][0] > .25) else None


def _set_divisions(measure, value):
    attr = measure.find('attributes')
    if attr is None:
        attr = ET.Element('attributes')
        first_music = next((i for i, elem in enumerate(measure) if elem.tag not in ('print', ET.Comment)), len(measure))
        measure.insert(first_music, attr)
    div = attr.find('divisions')
    if div is None:
        div = ET.Element('divisions')
        attr.insert(0, div)
    div.text = str(value)


def _apply_measure(measure, groups, old_div):
    lengths = {note: length for matched in groups for chord, _, length, _ in matched.rhythm() for note in chord}
    new_div = lcm(old_div, *(length.denominator for length in lengths.values()))
    old_cursor, new_cursor = Fraction(), Fraction()
    ticks = {}
    for e in measure:
        duration = e.find('duration')
        if duration is None:
            continue
        old = Fraction(duration.text) / old_div
        new = lengths.get(e, old)
        if e.tag == 'backup':
            # A full rewind has an unambiguous new position even in a multi-voice measure.
            if old != old_cursor or new_cursor <= 0:
                return None
            new = new_cursor
            old_cursor, new_cursor = Fraction(), Fraction()
        elif e.find('chord') is None:
            old_cursor += old
            new_cursor += new
        ticks[duration] = int(new * new_div)
    for elem, value in ticks.items():
        elem.text = str(value)
    for offset in measure.iter('offset'):
        offset.text = str(int(Fraction(offset.text) * new_div / old_div))
    if new_div != old_div:
        _set_divisions(measure, new_div)
    for matched in groups:
        group = matched.printed
        rhythm = list(matched.rhythm())
        first_tuplet = len(group.leading) if matched.full_beam else 0
        last_tuplet = first_tuplet + len(group.stems) - 1
        for i, (chord, depth, _, is_tuplet) in enumerate(rhythm):
            for n in chord:
                typ = n.find('type')
                if typ is None:
                    typ = ET.SubElement(n, 'type')
                typ.text = _TYPES[depth]
                if is_tuplet:
                    mod = ET.Element('time-modification')
                    n.insert(list(n).index(typ) + 1, mod)
                    ET.SubElement(mod, 'actual-notes').text = str(group.actual)
                    ET.SubElement(mod, 'normal-notes').text = str(group.normal)
                # Replace the affected secondary beam levels with the printed ones.
                original = {int(be.get('number', '1')): be.text for be in n.findall('beam')}
                for be in n.findall('beam'):
                    n.remove(be)
                if n is chord[0]:
                    for level in range(1, depth + 1):
                        be = ET.Element('beam', number=str(level))
                        if matched.full_beam:
                            be.text = group.full_beam_types[i][level - 1]
                        else:
                            prev = rhythm[i - 1][1] >= level if i else original.get(level) in ('continue', 'end')
                            nxt = (rhythm[i + 1][1] >= level if i + 1 < len(rhythm)
                                   else original.get(level) in ('continue', 'begin'))
                            be.text = ('continue' if prev and nxt else 'end' if prev else 'begin' if nxt
                                       else 'backward hook' if i else 'forward hook')
                        insert = next((k for k, e in enumerate(n) if e.tag in ('notations', 'lyric')), len(n))
                        n.insert(insert, be)
                    if i in (first_tuplet, last_tuplet):
                        notations = n.find('notations')
                        if notations is None:
                            notations = ET.SubElement(n, 'notations')
                        if i == first_tuplet:
                            ET.SubElement(notations, 'tuplet', type='start', bracket='yes' if group.bracket else 'no')
                        else:
                            ET.SubElement(notations, 'tuplet', type='stop')
    return new_div


def apply_pdf_tuplets(xml: str, document, page_number: int, size: tuple[int, int]) -> tuple[str, list[dict]]:
    page = document[page_number - 1]
    try:
        boxes = [b for b in pdf_page_boxes(page, size) if re.fullmatch(r'[2-9](?::[2-9])?', b['text'])]
        if not boxes or page.get_rotation() != 0:
            return xml, []
        groups = list(_printed_groups(boxes, *_geometry(page, size)))
    finally:
        page.close()
    if not groups:
        return xml, []
    root = parse_keep_comments(xml)
    measures = {}
    for part in root.findall('part'):
        old_div = 1
        for measure in part.findall('measure'):
            divisions = measure.findall('attributes/divisions')
            if divisions:
                old_div = int(divisions[-1].text)
            if len(divisions) <= 1:
                measures[measure] = (list(_lanes(measure)), old_div)
    changes = defaultdict(list)
    used = set()
    for group in groups:
        match = _match(group, measures)
        if match:
            measure, matched = match
            notes = {n for chord in matched.events for n in chord}
            if not notes.intersection(used):
                changes[measure].append(matched)
                used.update(notes)
    evidence = []
    for part in root.findall('part'):
        old_div, emitted_div = 1, 1
        for measure in part.findall('measure'):
            divisions = measure.findall('attributes/divisions')
            if divisions:
                old_div = emitted_div = int(divisions[-1].text)
            elif emitted_div != old_div:
                _set_divisions(measure, old_div)
                emitted_div = old_div
            if measure not in changes or len(divisions) > 1:
                continue
            value = _apply_measure(measure, changes[measure], old_div)
            if value:
                emitted_div = value
                for matched in changes[measure]:
                    group = matched.printed
                    evidence.append(dict(part=part.get('id'), measure=measure.get('number'),
                                         actual=group.actual, normal=group.normal, notes=len(group.stems)))
    return (ET.tostring(root, encoding='unicode') if evidence else xml), evidence
