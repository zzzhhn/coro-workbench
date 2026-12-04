#!/usr/bin/env python3
"""Score a recognized MusicXML against the printed vector layer of its PDF.

For an engraved (born-digital) PDF every notehead and rest is a SMuFL glyph at
an exact position, so the page itself is the reference. This compares:

  * notehead recall      printed heads that a recognized note covers
  * note precision       recognized notes that sit on a printed head
  * pitch agreement      of the matched notes, same step/octave/accidental
  * rest recall          printed rests that a recognized rest covers

The page sequence score tolerates bar shifts; a second score requires each
pair to be in the same independently located printed measure.

    python scripts/audit-omr-vector.py --pdf score.pdf --job data/omr/<id>
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import sys
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server.omr_vector import (ACCIDENTALS, CLEF_BASE, CLEFS, RESTS, STEP_GLYPHS, STEPS,
                               _duration, _stem_attached, staff_boxes, read_page)


@dataclass
class Printed:
    page: int
    x: float
    y: float
    staff: int
    kind: str          # note / rest
    step: str | None
    octave: int | None
    alter: int
    part: str = ''     # printed instrument (reference) or recognized part name
    length: object = None  # written value in quarters, tuplets ignored
    measure: int = 0
    onset: float = 0.0
    system: int = 0    # printed system on the page
    rank: int = 1      # staff within its instrument (1 upper, 2 lower)


def _key_fifths(glyphs, staff, clef):
    s = staff.space
    start = clef.right if clef else staff.left
    zone = [g for g in glyphs if g.char in ACCIDENTALS
            and start - .2 * s <= g.left <= staff.left + 14 * s
            and staff.top - 3 * s <= g.y <= staff.bottom + 3 * s]
    zone.sort(key=lambda g: g.left)
    sharps = sum(1 for g in zone if g.char == 0xE262)
    flats = sum(1 for g in zone if g.char in (0xE260, 0xE264))
    if sharps and not flats:
        return min(7, sharps)
    if flats and not sharps:
        return -min(7, flats)
    return 0


def _staff_clef(glyphs, staff):
    s = staff.space
    found = [g for g in glyphs if g.char in CLEFS
             and staff.left - 4 * s <= g.left <= staff.left + 9 * s
             and staff.top - 2.5 * s <= g.y <= staff.bottom + 2.5 * s]
    found.sort(key=lambda g: g.left)
    return (CLEFS[found[0].char], found[0]) if found else ('G', None)


def _alter_for(step, octave, fifths):
    if fifths > 0 and step in 'FCGDAEB'[:fifths]:
        return 1
    if fifths < 0 and step in 'BEADGCF'[:-fifths]:
        return -1
    return 0


def _accidental_origins(document, page_number):
    """(left, right) -> baseline y of every Leland accidental on the page.

    A SMuFL accidental is drawn on the baseline of the note it alters; its box
    centre is not (a flat's bowl hangs below the centre), so the box centre
    attaches a flat to the head a step above.
    """
    from ctypes import byref, c_double, c_int, create_string_buffer

    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    textpage = page.get_textpage()
    out = {}
    try:
        for index in range(textpage.count_chars()):
            char = raw.FPDFText_GetUnicode(textpage, index)
            if char not in ACCIDENTALS:
                continue
            font, flags = create_string_buffer(72), c_int()
            if not raw.FPDFText_GetFontInfo(textpage, index, font, len(font), byref(flags)):
                continue
            if font.value.split(b'+')[-1] != b'Leland':
                continue
            left, _, right, top = textpage.get_charbox(index)
            x, y = c_double(), c_double()
            # Key signatures repeat the same x on every staff: key by top too.
            if raw.FPDFText_GetCharOrigin(textpage, index, byref(x), byref(y)):
                out[(round(left, 1), round(right, 1), round(height - top, 1))] = height - y.value
    finally:
        textpage.close()
    return out


def _printed_arcs(document, page_number):
    """(left, right, y) of every filled tie or slur outline on the page.

    MuseScore draws a tie as one filled outline of six Bezier curves; its
    ends sit beside the two heads it joins.
    """
    from ctypes import byref, c_int

    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    out = []
    for obj in page.get_objects(max_depth=1):
        if obj.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        count = raw.FPDFPath_CountSegments(obj)
        if count not in (7, 8):
            continue
        fill, stroke = c_int(), c_int()
        if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)) or not fill.value:
            continue
        kinds = [raw.FPDFPathSegment_GetType(raw.FPDFPath_GetPathSegment(obj, index)) for index in range(count)]
        if kinds[0] != raw.FPDF_SEGMENT_MOVETO or kinds.count(raw.FPDF_SEGMENT_BEZIERTO) < 6:
            continue
        left, bottom, right, top = obj.get_bounds()
        if right - left < 3 * (top - bottom):
            continue
        out.append((left, right, (height - top + height - bottom) / 2))
    return out


def _ledger_rules(document, page_number):
    """(left, right, y) of short horizontal stroked rules: ledger lines."""
    from ctypes import byref, c_int

    from pypdfium2 import raw

    page = document[page_number - 1]
    try:
        height = page.get_size()[1]
        out = []
        for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH], max_depth=1):
            if raw.FPDFPath_CountSegments(obj) != 2:
                continue
            fill, stroke = c_int(), c_int()
            if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)) or not stroke.value:
                continue
            left, bottom, right, top = obj.get_bounds()
            if 40 < right - left < 300 and top - bottom < 30:
                out.append((left, right, height - (top + bottom) / 2))
        return out
    finally:
        page.close()


def _barlines(stems, staff):
    """x of every barline crossing this staff (wide strokes spanning it)."""
    s = staff.space
    xs = sorted(stroke.x for stroke in stems if stroke.width > .14 * s
                and stroke.top <= staff.top + .3 * s and stroke.bottom >= staff.bottom - .3 * s
                and staff.left + 3 * s < stroke.x)
    columns = []
    for x in xs:
        if not columns or x - columns[-1] > 2 * s:
            columns.append(x)
    return columns


def _tie_ends(document, page_number):
    """Read the endpoints, not the bounding-box centre of a bowed tie."""
    from ctypes import byref, c_float, c_int
    from pypdfium2 import raw

    page = document[page_number - 1]
    try:
        height = page.get_size()[1]
        arcs = []
        for path in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH], max_depth=1):
            if raw.FPDFPath_CountSegments(path) != 7:
                continue
            fill, stroke = c_int(), c_int()
            if not raw.FPDFPath_GetDrawMode(path, byref(fill), byref(stroke)) or not fill.value or stroke.value:
                continue
            seg = [raw.FPDFPath_GetPathSegment(path, i) for i in range(7)]
            if [raw.FPDFPathSegment_GetType(k) for k in seg] != [raw.FPDF_SEGMENT_MOVETO] + 6*[raw.FPDF_SEGMENT_BEZIERTO]:
                continue
            points = []
            for k in seg:
                x, y = c_float(), c_float()
                raw.FPDFPathSegment_GetPoint(k, byref(x), byref(y))
                px, py = path.get_matrix().on_point(x.value, y.value)
                points.append((px, height - py))
            (x, y), (b, by), (c, cy), (end, ey), (f, fy), (g, gy), last = points
            bow = (by + cy)/2 - y
            if (end > x and last == (x, y) and x < b < c < end and abs(ey-y) < abs(bow)*.1
                    and abs(cy-by) < abs(bow)*.1 and abs(gy-fy) < abs(bow)*.1
                    and abs(g-b) < (end-x)*.05 and abs(f-c) < (end-x)*.05 and (fy+gy-2*y)*bow > 0):
                arcs.append((x, end, y, bow))
        return arcs
    finally:
        page.close()


def _whole_tie_carries(records):
    """Propagate an explicit sign only across consecutive, unambiguously joined heads."""
    import re

    held = {}
    lanes = defaultdict(list)
    for event, staff, explicit, arcs in records:
        lanes[event.part, event.rank, event.step, event.octave].append((event, staff, explicit, arcs))

    def ends(n, s, arcs, incoming):
        found = []
        for arc in arcs:
            left, right, y, bow = arc
            dx = ((n.x - right) if incoming else (left - n.x)) / s.space
            dy = (y - n.y) / s.space
            if not .20 < abs(bow)/s.space < 3 or not -.15 < dx < 1.2:
                continue
            if (abs(dy) < .28 and dx > .3) or (.43 < abs(dy) < .99 and dy*bow > 0 and dx < .65):
                found.append(arc)
        return found

    for lane in lanes.values():
        before = None
        supported = False
        prev_bar = None
        for n, staff, explicit, arcs in sorted(lane, key=lambda r: (r[0].page, r[0].system, r[0].x)):
            joined = False
            if before and supported and not explicit and n.length == 4:
                prev, old_staff, old_arcs = before
                if prev.measure > 0 and prev.measure + 1 == n.measure:
                    a, b = ends(prev, old_staff, old_arcs, False), ends(n, staff, arcs, True)
                    if prev.page == n.page and prev.system == n.system:
                        joined = len(set(a) & set(b)) == 1
                    elif n.page in (prev.page, prev.page + 1):
                        a = [v for v in a if abs(v[1] - old_staff.right) < old_staff.space]
                        b = [v for v in b if 0 < (n.x-v[0])/staff.space < 3.5]
                        joined = len(a) == len(b) == 1 and a[0][3]*b[0][3] > 0
                    if joined:
                        n.alter = prev.alter
            # A sign holds to the barline, so a later head of the same pitch in
            # the bar is as well supported as the signed one (G-flat chord,
            # re-struck as a tied half note, then tied over the barline).
            same_bar = (before is not None and supported and prev_bar == (n.page, n.system, n.measure)
                        and n.alter == before[0].alter)
            before, supported = (n, staff, arcs), explicit or joined or same_bar
            prev_bar = (n.page, n.system, n.measure)
            held[id(n)] = supported

    # The merge key follows braces, so one printed staff can change its number
    # at a system break (Synth 4 → Synth 3) while a tie runs across it. Carry
    # the sign only when both tie halves are found and exactly one source fits.
    family = lambda name: re.sub(r'\s+\d+$', '', name or '')
    records = list(records)
    for n, staff, explicit, arcs in records:
        if explicit or n.length != 4:
            continue
        incoming = [v for v in ends(n, staff, arcs, True) if 0 < (n.x - v[0]) / staff.space < 3.5]
        if len(incoming) != 1:
            continue
        sources = []
        for prev, old_staff, prev_explicit, old_arcs in records:
            if (prev is n or prev.part == n.part or family(prev.part) != family(n.part) or prev.rank != n.rank
                    or (prev.step, prev.octave) != (n.step, n.octave) or prev.measure + 1 != n.measure
                    or (prev.page, prev.system) == (n.page, n.system) or not held.get(id(prev))
                    or n.page not in (prev.page, prev.page + 1)):
                continue
            outgoing = [v for v in ends(prev, old_staff, old_arcs, False) if abs(v[1] - old_staff.right) < old_staff.space]
            if len(outgoing) == 1 and outgoing[0][3] * incoming[0][3] > 0:
                sources.append(prev)
        if len(sources) == 1 and n.alter != sources[0].alter:
            n.alter = sources[0].alter


def printed_events(document, page_count):
    """Every printed notehead and rest, with its pitch and owning staff."""
    from server.omr_systems import system_plan

    plan = {page['page']: page for page in (system_plan(document, list(range(1, page_count + 1))) or [])}
    out = []
    tie_records = []
    next_measure = 1
    for page_number in range(1, page_count + 1):
        glyphs, rows, stems, beams = read_page(document, page_number)
        staves = staff_boxes(rows)
        names = list(plan.get(page_number, {}).get('names') or [''] * len(staves))
        where = {}
        page_plan = plan.get(page_number, {})
        for system, (spans, keys) in enumerate(zip(page_plan.get('spans') or [], page_plan.get('keys') or [])):
            for span, key in zip(spans, keys):
                for rank, index in enumerate(span, 1):
                    where[index] = (system, rank)
                    # The merge key tells repeated labels apart (Synth 1..4).
                    names[index] = key
        info = []
        for staff in staves:
            clef, glyph = _staff_clef(glyphs, staff)
            info.append((staff, clef, _key_fifths(glyphs, staff, glyph)))
        centres = [((staff.top + staff.bottom) / 2, staff, clef, fifths, names[index] if index < len(names) else '',
                    where.get(index, (0, 1)))
                   for index, (staff, clef, fifths) in enumerate(info)]
        origins = _accidental_origins(document, page_number)
        heads = [g for g in glyphs if g.char in STEP_GLYPHS]
        marks = []
        for mark in glyphs:
            if mark.char in ACCIDENTALS:
                y = origins.get((round(mark.left, 1), round(mark.right, 1), round(mark.top, 1)), mark.y)
                marks.append((mark, y))
        # Per staff: key changes (accidentals that alter no head) and barlines.
        changes, bars = {}, {}
        for staff, clef, fifths in info:
            s = staff.space
            loose = [mark for mark, y in marks
                     if staff.left + 14 * s < mark.left <= staff.right
                     and staff.top - 3 * s <= y <= staff.bottom + 3 * s
                     and not any(0 < head.left - mark.right <= 2.5 * s and abs(head.y - y) <= .3 * s
                                 for head in heads)]
            loose.sort(key=lambda mark: mark.left)
            clusters = []
            for mark in loose:
                if clusters and mark.left - clusters[-1][-1].right <= 1.2 * s:
                    clusters[-1].append(mark)
                else:
                    clusters.append([mark])
            changes[id(staff)] = [(cluster[-1].right, (min(7, sum(m.char == 0xE262 for m in cluster))
                                                       or -min(7, sum(m.char in (0xE260, 0xE264) for m in cluster))))
                                  for cluster in clusters]
            bars[id(staff)] = _barlines(stems, staff)
        starts = {}
        groups = page_plan.get('groups') or []
        if not groups:
            next_measure = None
        for system, group in enumerate(groups):
            ordered = [bars[id(staves[index])] for index in group]
            edges = ordered[0]
            # Only trust the bar clock when the staves agree through the
            # closing barline, including the thick stroke of a final repeat.
            if not edges or any(len(row) != len(edges) or abs(row[-1] - staves[index].right) > 2 * staves[index].space
                                or any(abs(x - y) > .5 * staves[index].space for x, y in zip(row, edges))
                                for row, index in zip(ordered, group)):
                next_measure = None
            if next_measure is not None:
                starts[system] = next_measure
                next_measure += len(edges)
        arcs = _printed_arcs(document, page_number)
        endpoints = _tie_ends(document, page_number)
        rules = _ledger_rules(document, page_number)
        spelled: list[tuple] = []  # (glyph, alter) of heads already read
        local: dict[tuple, int] = {}
        for glyph in sorted(glyphs, key=lambda g: g.left):
            if glyph.char not in STEP_GLYPHS and glyph.char not in RESTS:
                continue
            owners = [entry for entry in centres if entry[1].left <= glyph.left <= entry[1].right]
            if not owners:
                continue
            owner = min(owners, key=lambda entry: abs(entry[0] - glyph.y))
            if glyph.char in STEP_GLYPHS and not owner[1].top - .3 * owner[1].space <= glyph.y <= owner[1].bottom + .3 * owner[1].space:
                # A head on ledger lines can sit nearer the neighbouring staff;
                # its stem runs into the staff it belongs to.
                stem = _stem_attached(glyph, stems, owner[1].space)
                if stem is not None:
                    crossed = [entry for entry in owners
                               if stem.top < entry[1].bottom and stem.bottom > entry[1].top]
                    if len(crossed) == 1:
                        owner = crossed[0]
                else:
                    # A whole note has no stem. Its ledger lines run from the
                    # head towards the staff it belongs to.
                    s = owner[1].space
                    ledgers = [y for left, right, y in rules if left - 1 <= glyph.x <= right + 1
                               and .3 * s < abs(y - glyph.y) < 4 * s]
                    # The ledger nearest a staff sits one space outside its
                    # edge line; a chord-mate's ledger on the far side does not.
                    def continues(entry):
                        staff_ = entry[1]
                        edge = staff_.top if glyph.y < staff_.top else staff_.bottom if glyph.y > staff_.bottom else None
                        if edge is None:
                            return False
                        between = [y for y in ledgers if min(edge, glyph.y) - .3 * s < y < max(edge, glyph.y) + .3 * s]
                        return bool(between) and abs(abs(min(between, key=lambda y: abs(y - edge)) - edge) - staff_.space) < .2 * staff_.space
                    side = [entry for entry in owners if continues(entry)]
                    if len(side) == 1:
                        owner = side[0]
            _, staff, clef, fifths, name, (system, rank) = owner
            s = staff.space
            if clef == 'perc' or not staff.top - 5 * s <= glyph.y <= staff.bottom + 5 * s:
                continue
            measure = sum(1 for x in bars[id(staff)] if x < glyph.x)
            number = starts[system] + measure if system in starts else 0
            if glyph.char in STEP_GLYPHS:
                position = round((staff.bottom - glyph.y) / (s / 2))
                octave, index = CLEF_BASE[clef]
                index += position
                octave += index // 7
                step = STEPS[index % 7]
                for edge, value in changes.get(id(staff), []):
                    if edge < glyph.left:
                        fifths = value
                alter = _alter_for(step, octave, fifths)
                # An accidental lasts to the barline for that line or space.
                alter = local.get((id(staff), measure, step, octave), alter)
                attached = [mark for mark, y in marks if mark.left < glyph.left
                            and abs(y - glyph.y) <= .3 * s
                            and glyph.left - mark.right <= 2.5 * s]
                if attached:
                    alter = ACCIDENTALS[max(attached, key=lambda mark: mark.left).char]
                    local[(id(staff), measure, step, octave)] = alter
                else:
                    # A tie carries the spelling of the head it comes from,
                    # also across the barline that would reset it.
                    for left, right, y in arcs:
                        if not (-.3 * s < glyph.left - right <= 1.5 * s and abs(y - glyph.y) <= 1.2 * s):
                            continue
                        source = [(head, value) for head, value in spelled
                                  if abs(head.y - glyph.y) <= .3 * s and -.3 * s <= left - head.right <= 1.5 * s]
                        if source:
                            alter = source[-1][1]
                            break
                spelled.append((glyph, alter))
                out.append(Printed(page_number - 1, glyph.x, glyph.y, id(staff),
                                   'note', step, octave, alter, name,
                                   _duration(glyph, glyphs, stems, beams, s), measure=number, system=system, rank=rank))
                if name:
                    tie_records.append((out[-1], staff, bool(attached), endpoints))
            else:
                value = RESTS[glyph.char]
                if any(mark.char == 0xE1E7 and 0 < mark.left - glyph.right <= .9 * s
                       and abs(mark.y - glyph.y) <= 1.2 * s for mark in glyphs):
                    value += value / 2  # a dotted rest; double-dotted rests are not used here
                out.append(Printed(page_number - 1, glyph.x, glyph.y, id(staff),
                                   'rest', None, None, 0, name, value, measure=number, system=system, rank=rank))
    _whole_tie_carries(tie_records)
    return out


def recognized_events(job: Path):
    review = json.loads((job / 'review.json').read_text(encoding='utf-8'))
    xml = ET.parse(job / 'recognized.musicxml').getroot()
    headers = {node.get('id'): node.findtext('part-name') or '' for node in xml.findall('part-list/score-part')}
    part_names = [headers.get(part.get('id'), '') for part in xml.findall('part')]
    found = {}
    for part in xml.findall('part'):
        for measure in part.findall('measure'):
            for note in measure.findall('note'):
                ref = note.get('id')
                if not ref:
                    continue
                pitch = note.find('pitch')
                length = _written(note)
                if pitch is None:
                    found[ref] = ('rest', None, None, 0, length)
                    continue
                found[ref] = ('note', pitch.findtext('step'),
                              int(pitch.findtext('octave')),
                              int(pitch.findtext('alter') or 0), length)
    pages = {entry['page']: entry for entry in review['pages']}
    out = []
    for entry in review['notes']:
        kind = found.get(entry['ref'])
        if kind is None:
            continue
        page = pages.get(entry['page'])
        if page is None or not entry['point']:
            continue
        scale_x = 9921.0 / page['width']
        scale_y = 14031.0 / page['height']
        out.append(Printed(entry['page'], entry['point'][0] * scale_x,
                           entry['point'][1] * scale_y, entry['partIndex'] * 100 + entry['staff'],
                           kind[0], kind[1], kind[2], kind[3],
                           part_names[entry['partIndex']] if entry['partIndex'] < len(part_names) else '',
                           kind[4], int(entry.get('measure') or 0), float(entry.get('onsetBeats') or 0)))
    return out


TYPES = {'whole': Fraction(4), 'half': Fraction(2), 'quarter': Fraction(1), 'eighth': Fraction(1, 2),
         '16th': Fraction(1, 4), '32nd': Fraction(1, 8), '64th': Fraction(1, 16)}


def _written(note):
    """Written value from <type> and dots; a whole-bar rest has no type."""
    base = TYPES.get(note.findtext('type') or '')
    if base is None:
        return None
    add = base
    for _ in note.findall('dot'):
        add /= 2
        base += add
    return base


def register(reference, candidate, space=83.0):
    """Shift recognized positions onto the printed heads, page by page.

    homr reports an attention centre, about half a staff space left of the
    head. Positions are compared after removing each page's median offset,
    measured on notes of the same instrument and pitch, so the window can be
    tight enough that neighbouring chord tones are not confused.
    """
    from statistics import median

    by_key = {}
    for item in candidate:
        if item.kind == 'note':
            by_key.setdefault((item.page, _instrument(item.part), item.step, item.octave, item.alter), []).append(item)
    offsets = {}
    for target in reference:
        if target.kind != 'note':
            continue
        options = by_key.get((target.page, _instrument(target.part), target.step, target.octave, target.alter))
        if not options:
            continue
        near = min(options, key=lambda item: (item.x - target.x) ** 2 + (item.y - target.y) ** 2)
        if abs(near.x - target.x) < 3 * space and abs(near.y - target.y) < 3 * space:
            offsets.setdefault(target.page, []).append((near.x - target.x, near.y - target.y))
    shift = {page: (median(dx for dx, _ in values), median(dy for _, dy in values))
             for page, values in offsets.items() if len(values) >= 5}
    return [Printed(item.page, item.x - shift.get(item.page, (0, 0))[0], item.y - shift.get(item.page, (0, 0))[1],
                    item.staff, item.kind, item.step, item.octave, item.alter, item.part, item.length,
                    item.measure, item.onset)
            for item in candidate], shift


def _instrument(name: str) -> str:
    """Printed label or part name -> one comparable instrument family."""
    from server.omr_vector import instrument_name

    import re

    # `Crystal Synthesizer 2` keeps its number: it is a different part from
    # `Crystal Synthesizer 1`, though both are printed as `Synth.`.
    match = re.fullmatch(r'(.*?)\s+(\d+)', (name or '').strip())
    if match:
        return f'{instrument_name(match.group(1))} {match.group(2)}'
    return instrument_name(name or '')


def align(reference, candidate, tolerance):
    """One-to-one greedy match by page, kind and printed position.

    Matching by position first and pitch second keeps a wrong pitch from also
    being counted as a missing note.
    """
    pairs = []
    by_page = {}
    for index, item in enumerate(candidate):
        by_page.setdefault((item.page, item.kind), []).append((index, item))
    for target in reference:
        for index, item in by_page.get((target.page, target.kind), []):
            gap = ((item.x - target.x) ** 2 + (item.y - target.y) ** 2) ** .5
            if gap <= tolerance:
                pairs.append((gap, id(target), index, target, item))
    pairs.sort(key=lambda pair: pair[0])
    used_ref, used_rec, matched, pitch_ok, per_page = set(), set(), 0, 0, {}
    same_part = 0
    align.lengths = [0, 0]
    for gap, ref_key, index, target, item in pairs:
        if ref_key in used_ref or index in used_rec:
            continue
        used_ref.add(ref_key)
        used_rec.add(index)
        matched += 1
        entry = per_page.setdefault(target.page, [0, 0, 0])
        entry[0] += 1
        if _instrument(target.part) == _instrument(item.part):
            same_part += 1
            entry[2] += 1
        if target.length is not None and item.length is not None:
            align.lengths[0] += 1
            align.lengths[1] += target.length == item.length
        if target.kind == 'note' and (item.step, item.octave, item.alter) == (target.step, target.octave, target.alter):
            pitch_ok += 1
            entry[1] += 1
    return matched, pitch_ok, per_page, same_part


def _staff_rank(items):
    """Each printed staff -> its rank (1, 2) within its instrument on that page."""
    tops = {}
    for item in items:
        tops.setdefault((item.page, _instrument(item.part)), {}).setdefault(item.staff, []).append(item.y)
    rank = {}
    for (page, _), staves in tops.items():
        ordered = sorted(staves, key=lambda staff: min(staves[staff]))
        for index, staff in enumerate(ordered):
            rank[(page, staff)] = index + 1
    return rank


def _tokens(items, ordered_key):
    out = []
    for item in sorted(items, key=ordered_key):
        if item.kind == 'note':
            out.append(('note', item.step, item.octave, item.alter, item.length))
        else:
            out.append(('rest', None, None, 0, item.length))
    return out


def sequence_accuracy(reference, recognized, space=83.0, *, same_measure=False):
    """Note-by-note and rest-by-rest accuracy along each printed staff.

    Each staff of each instrument on each page is read left to right (chord
    tones low to high), and the recognized staff is read in its own time
    order. An edit-distance alignment pairs them, so a missed or invented
    symbol costs one symbol, not everything after it. A printed note counts as
    exact when the paired recognized note has the same written pitch and the
    same written value; a rest when it has the same value.
    """
    from difflib import SequenceMatcher

    printed = {}
    for item in reference:
        key = (item.page, _instrument(item.part), item.rank, item.measure if same_measure else 0)
        printed.setdefault(key, []).append(item)
    found = {}
    for item in recognized:
        key = (item.page, _instrument(item.part), item.staff % 100, item.measure if same_measure else 0)
        found.setdefault(key, []).append(item)

    column = {}
    for items in printed.values():
        # A chord with a second puts heads on both sides of the stem, about a
        # head width apart; chain heads into one column within 1.3 spaces.
        ordered = sorted(items, key=lambda item: (item.system, item.x))
        start, members = None, []
        for item in ordered:
            # A whole-note second has no stem to share: the displaced head sits
            # a full head width right, a step (half a space) from a chord tone.
            second = any(abs(item.y - other.y) <= .6 * space and item.x - other.x <= 1.6 * space
                         and item.kind == other.kind == 'note' for other in members)
            if start is None or item.system != start.system or (item.x - start.x > 1.3 * space and not second):
                start, members = item, []
            members.append(item)
            column[id(item)] = start.x

    def printed_order(item):
        # Systems top to bottom, columns left to right, chord tones low to high.
        # A whole-bar rest is centred in the bar by convention; it still
        # starts on the downbeat, so it reads before the bar's other columns.
        if same_measure and item.kind == 'rest' and item.length == 4:
            return (item.system, -float('inf'), False, -item.y)
        return (item.system, column[id(item)], item.kind != 'rest', -item.y)

    def found_order(item):
        return (item.measure, item.onset, item.kind != 'rest', STEPS.index(item.step) + 7 * item.octave if item.step else 0)

    totals = {'notes': 0, 'notesExact': 0, 'notesPitch': 0, 'rests': 0, 'restsExact': 0,
              'recognizedNotes': 0, 'recognizedRests': 0}
    per_part = {}
    misses = []
    for key, items in printed.items():
        want = _tokens(items, printed_order)
        got = _tokens(found.get(key, []), found_order)
        part = per_part.setdefault(key[1], {'notes': 0, 'notesExact': 0, 'notesPitch': 0, 'rests': 0, 'restsExact': 0})
        # Align on pitch and kind; value is scored on the pairs.
        # Pitch agreement aligns on kind and pitch. Exactness aligns on the
        # whole token: identical rests otherwise let an extra rest steal the
        # pairing of the correct ones and count them wrong.
        matcher = SequenceMatcher(None, [t[:4] for t in want], [t[:4] for t in got], autojunk=False)
        for block in matcher.get_matching_blocks():
            for offset in range(block.size):
                if want[block.a + offset][0] == 'note':
                    totals['notesPitch'] += 1
                    part['notesPitch'] += 1
        paired = set()
        exact = SequenceMatcher(None, [t if t[4] is not None else (*t[:4], 'unknown') for t in want], got, autojunk=False)
        for block in exact.get_matching_blocks():
            for offset in range(block.size):
                a = want[block.a + offset]
                paired.add(block.a + offset)
                field = 'notesExact' if a[0] == 'note' else 'restsExact'
                totals[field] += 1
                part[field] += 1
        for index, token in enumerate(want):
            field = 'notes' if token[0] == 'note' else 'rests'
            totals[field] += 1
            part[field] += 1
            if index not in paired:
                misses.append({'page': key[0] + 1, 'part': key[1], 'staff': key[2], 'measure': key[3],
                               'printed': list(map(str, token)),
                               'recognized': [list(map(str, t)) for t in got]})
    for key, items in found.items():
        for item in items:
            totals['recognizedNotes' if item.kind == 'note' else 'recognizedRests'] += 1
    ratio = lambda a, b: round(a / max(1, b), 4)
    return {
        'notePitchAccuracy': ratio(totals['notesPitch'], totals['notes']),
        'noteExactAccuracy': ratio(totals['notesExact'], totals['notes']),
        'restExactAccuracy': ratio(totals['restsExact'], totals['rests']),
        'symbolExactAccuracy': ratio(totals['notesExact'] + totals['restsExact'], totals['notes'] + totals['rests']),
        'counts': totals,
        'misses': misses,
        'parts': {name: {'notes': value['notes'], 'pitch': ratio(value['notesPitch'], value['notes']),
                         'exact': ratio(value['notesExact'], value['notes']),
                         'rests': value['rests'], 'restExact': ratio(value['restsExact'], value['rests'])}
                  for name, value in sorted(per_part.items())},
    }


def pitch_multiset(reference, recognized, by_part=False):
    """Per page, how many written pitches the engine got, independent of bar and part.

    Position matching is confounded by note count: a score that invents extra
    notes lands more of them near printed heads. Comparing the multiset of
    written pitches per page answers the musical question without that bias.
    """
    from collections import Counter

    key = (lambda item: (item.page, _instrument(item.part), item.step, item.octave, item.alter)) if by_part \
        else (lambda item: (item.page, item.step, item.octave, item.alter))
    expected = Counter(key(item)
                       for item in reference if item.kind == 'note')
    got = Counter(key(item)
                  for item in recognized if item.kind == 'note')
    common = sum((expected & got).values())
    return {
        'recall': round(common / max(1, sum(expected.values())), 4),
        'precision': round(common / max(1, sum(got.values())), 4),
        'printedNotes': sum(expected.values()),
        'recognizedNotes': sum(got.values()),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pdf', required=True)
    parser.add_argument('--job', required=True)
    parser.add_argument('--json', action='store_true')
    parser.add_argument('--skip-part', action='append', default=[],
                        help='printed instrument to leave out (e.g. Drumset: homr reads it as pitched)')
    args = parser.parse_args()
    import pypdfium2

    document = pypdfium2.PdfDocument(args.pdf)
    try:
        printed = printed_events(document, len(document))
    finally:
        document.close()
    recognized = recognized_events(Path(args.job))
    skipped = {_instrument(name) for name in args.skip_part}
    if skipped:
        printed = [item for item in printed if _instrument(item.part) not in skipped]
        recognized = [item for item in recognized if _instrument(item.part) not in skipped]
    note_ref = [item for item in printed if item.kind == 'note']
    rest_ref = [item for item in printed if item.kind == 'rest']
    # One staff space in the reference PDF's points. homr's positions are
    # attention centres, not notehead centres, so a one-space radius is the
    # honest match window; tighter only measures registration, not reading.
    tolerance = 83.0
    raw_match, _, _, _ = align(note_ref, recognized, tolerance)
    recognized, shifts = register(printed, recognized)
    # After registration half a space separates a head from its neighbour a
    # step away in a chord; a wider window would pair across chord tones.
    tolerance = 0.6 * 83.0
    note_match, note_pitch, note_pages, note_part = align(note_ref, recognized, tolerance)
    note_lengths = list(align.lengths)
    rest_match, _, _, _ = align(rest_ref, recognized, tolerance)
    rest_lengths = list(align.lengths)
    note_extra = max(0, sum(1 for item in recognized if item.kind == 'note') - note_match)
    per_page = [{'page': page + 1, 'reference': sum(1 for item in note_ref if item.page == page),
                 'matched': counts[0], 'pitch': counts[1], 'samePart': counts[2]}
                for page, counts in sorted(note_pages.items())]
    result = {
        'printedNotes': len(note_ref), 'printedRests': len(rest_ref),
        'recognizedNotes': sum(1 for item in recognized if item.kind == 'note'),
        'recognizedRests': sum(1 for item in recognized if item.kind == 'rest'),
        'noteRecall': round(note_match / max(1, len(note_ref)), 4),
        'notePrecision': round(note_match / max(1, note_match + note_extra), 4),
        'pitchAgreement': round(note_pitch / max(1, note_match), 4),
        # Of the notes found on the page, how many landed in the instrument
        # printed at that position. Position recall cannot see a part shift,
        # because a shifted note keeps its page coordinates.
        'partAgreement': round(note_part / max(1, note_match), 4),
        'restRecall': round(rest_match / max(1, len(rest_ref)), 4),
        'restPrecision': round(rest_match / max(1, sum(1 for item in recognized if item.kind == 'rest')), 4),
        'noteValueAgreement': round(note_lengths[1] / max(1, note_lengths[0]), 4),
        'restValueAgreement': round(rest_lengths[1] / max(1, rest_lengths[0]), 4),
        'unregisteredNoteRecall': round(raw_match / max(1, len(note_ref)), 4),
        'registration': {page + 1: [round(dx, 1), round(dy, 1)] for page, (dx, dy) in sorted(shifts.items())},
        'pages': per_page,
        'pitchMultiset': pitch_multiset(reference=note_ref, recognized=recognized),
        'pitchMultisetByPart': pitch_multiset(reference=note_ref, recognized=recognized, by_part=True),
        'sequence': sequence_accuracy(printed, recognized),
        'sameMeasureSequence': sequence_accuracy(printed, recognized, same_measure=True)
            if printed and all(item.measure > 0 for item in printed) else None,
        'skipped': sorted(skipped),
    }
    print(json.dumps(result, ensure_ascii=False) if args.json else
          "\n".join(f"{key}: {value}" for key, value in result.items()))


if __name__ == '__main__':
    main()
