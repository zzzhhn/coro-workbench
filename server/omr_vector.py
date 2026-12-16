"""Read engraved (born-digital) scores straight from the PDF vector layer.

A MuseScore/Sibelius export carries exact staff lines, clefs, key signatures,
meters, noteheads, rests, stems, beams and dots as text glyphs (SMuFL) and
vector paths. Reading those is deterministic, unlike recognition from pixels,
so it is used only when the page really is engraved; scans and photos keep
going through homr/Audiveris.

Page coordinates are PDF points with y increasing downwards.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from ctypes import byref, c_double, c_float, c_int, create_string_buffer
from dataclasses import dataclass, field
from fractions import Fraction

STEP_GLYPHS = {0xE0A2: 'whole', 0xE0A3: 'half', 0xE0A4: 'black',
               0xE0A7: 'cross', 0xE0A8: 'crosshalf', 0xE0A9: 'crossblack',
               0xE0D8: 'diamondwhole', 0xE0D9: 'diamondhalf', 0xE0DB: 'diamond'}
RESTS = {0xE4E3: Fraction(4), 0xE4E4: Fraction(2), 0xE4E5: Fraction(1),
         0xE4E6: Fraction(1, 2), 0xE4E7: Fraction(1, 4), 0xE4E8: Fraction(1, 8),
         0xE4E9: Fraction(1, 16),
         0xE4F4: Fraction(4), 0xE4F5: Fraction(2)}  # restWholeLegerLine / restHalfLegerLine
# 0xE069 is MuseScore's unpitched percussion clef, not an alto clef.
# U+E084 is timeSig4, not a clef: MuseScore draws 4/4 as two stacked 4s.
# SMuFL: U+E052 is gClef8vb (guitar, tenor) and U+E062 is fClef; U+E064 is
# fClef8vb. Swapping E052/E062 read every bass and guitar staff five steps off.
CLEFS = {0xE050: 'G', 0xE052: 'G8', 0xE053: 'G8va', 0xE05C: 'C', 0xE062: 'F',
         0xE064: 'F8', 0xE069: 'perc'}
TIME_SIG = {0xE080 + digit: digit for digit in range(10)}
ACCIDENTALS = {0xE260: -1, 0xE261: 0, 0xE262: 1, 0xE263: 2, 0xE264: -2}
DOT = 0xE1E7
# Flag glyphs are up/down pairs; the pair index is the flag count.
FLAGS = {0xE240: (1, -1), 0xE241: (1, 1), 0xE242: (2, -1), 0xE243: (2, 1),
         0xE244: (3, -1), 0xE245: (3, 1), 0xE246: (4, -1), 0xE247: (4, 1)}

STEPS = 'CDEFGAB'
SHARP_ORDER = 'FCGDAEB'
FLAT_ORDER = 'BEADGCF'
# Bottom staff line as (letter index, octave) for each clef.
CLEF_BASE = {'G': (4, 2), 'G8': (3, 2), 'G8va': (5, 2), 'F': (2, 4), 'F8': (1, 4), 'C': (4, 3)}


@dataclass(frozen=True)
class Glyph:
    char: int
    left: float
    right: float
    top: float
    bottom: float
    origin_y: float | None = None

    @property
    def x(self):
        return (self.left + self.right) / 2

    @property
    def y(self):
        return (self.top + self.bottom) / 2


@dataclass
class Staff:
    top: float
    bottom: float
    space: float
    left: float
    right: float
    system: int = 0
    clef: str = 'G'
    fifths: int = 0
    beats: int = 4
    beat_type: int = 4
    sheet: int = 0

    @property
    def center(self):
        return (self.top + self.bottom) / 2

    @property
    def meter(self) -> Fraction:
        return Fraction(self.beats * 4, self.beat_type)


@dataclass
class Event:
    kind: str                     # "note" | "rest"
    x: float
    duration: Fraction
    onset: Fraction = Fraction(0)
    step: str | None = None
    octave: int | None = None
    alter: int = 0
    tuplet: int | None = None


@dataclass
class StaffMusic:
    staff: Staff
    name: str = ''
    measures: list[list[Event]] = field(default_factory=list)
    issues: list[str] = field(default_factory=list)


def _merge_spans(spans):
    """A staff line is often drawn in several pieces; join overlapping spans."""
    spans = sorted(spans)
    out = [list(spans[0])] if spans else []
    for left, right in spans[1:]:
        if left <= out[-1][1] + 2:
            out[-1][1] = max(out[-1][1], right)
        else:
            out.append([left, right])
    return [tuple(span) for span in out]


def staff_boxes(rows):
    """Five evenly spaced long lines make a staff; ledger lines are too short."""
    lines = {}
    for y, spans in rows.items():
        for left, right in _merge_spans(spans):
            if right - left > 300:
                lines.setdefault(y, []).append((left, right))
    merged = {y: (min(s[0] for s in v), max(s[1] for s in v)) for y, v in lines.items()}
    ys = sorted(merged)
    staves, index = [], 0
    while index + 4 < len(ys):
        five = ys[index:index + 5]
        gaps = [b - a for a, b in zip(five, five[1:])]
        if max(gaps) - min(gaps) < max(2.0, .05 * gaps[0]):
            staves.append(Staff(five[0], five[-1], sum(gaps) / 4,
                                min(merged[y][0] for y in five),
                                max(merged[y][1] for y in five)))
            index += 5
        else:
            index += 1
    return staves


def system_bands(document, page_number: int, staves) -> list[tuple[float, float]]:
    """Vertical extent of each system, from the leftmost opening barline.

    The opening barline is drawn as one stroked segment per system; where it
    breaks, a new system starts. This is exact for engraved layouts, where a
    page can mix a 9-staff system with 2-staff ones and spacing alone cannot
    tell them apart.
    """
    from ctypes import c_int

    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    left = min(staff.left for staff in staves)
    by_x: dict[int, list[tuple[float, float]]] = defaultdict(list)
    for obj in page.get_objects(max_depth=1):
        if obj.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        count = raw.FPDFPath_CountSegments(obj)
        fill, stroke = c_int(), c_int()
        if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)):
            continue
        x0, y0, x1, y1 = obj.get_bounds()
        width, tall = x1 - x0, y1 - y0
        left_, top_ = x0, height - y1
        right_, bottom_ = x1, height - y0
        if not (count == 2 and stroke.value and not fill.value):
            continue
        if not (12 <= right_ - left_ <= 60 and bottom_ - top_ > 150):
            continue
        if abs((left_ + right_) / 2 - left) > 12 * staves[0].space + 60:
            continue
        by_x[round((left_ + right_) / 2)].append((top_, bottom_))
    bands = []
    tallest = max((staff.bottom - staff.top for staff in staves), default=0)
    minimum = max(250.0, 2.2 * (staves[0].bottom - staves[0].top))
    for segments in by_x.values():
        merged = []
        for top_, bottom_ in sorted(segments):
            if merged and top_ <= merged[-1][1] + 10:
                merged[-1][1] = max(merged[-1][1], bottom_)
            else:
                merged.append([top_, bottom_])
        bands.extend((top_, bottom_) for top_, bottom_ in merged if bottom_ - top_ > minimum or bottom_ - top_ >= tallest * 2)
    return sorted(bands)


def system_groups(staves, bands=None):
    """Split staves into systems using barline bands, falling back to spacing."""
    if bands:
        groups = [[] for _ in bands]
        for staff in staves:
            centre = (staff.top + staff.bottom) / 2
            index = next((i for i, (top, bottom) in enumerate(bands) if top <= centre <= bottom), None)
            if index is not None:
                groups[index].append(staff)
        groups = [sorted(group, key=lambda staff: staff.top) for group in groups if group]
    else:
        groups, current = [], []
        for staff in staves:
            if current and staff.top - current[-1].bottom > 8.2 * staff.space:
                groups.append(current)
                current = []
            current.append(staff)
        if current:
            groups.append(current)
    for number, group in enumerate(groups, 1):
        for staff in group:
            staff.system = number
    return groups


def pitch_at(staff: Staff, y: float, clef: str | None = None):
    """(step, octave) for a notehead centre; every space or line is one step."""
    s = staff.space
    position = round((staff.bottom - y) / (s / 2))
    octave, index = CLEF_BASE[clef or staff.clef]
    index += position
    octave += index // 7
    return STEPS[index % 7], octave


def key_alter(step: str, fifths: int) -> int:
    if fifths > 0 and step in SHARP_ORDER[:fifths]:
        return 1
    if fifths < 0 and step in FLAT_ORDER[:-fifths]:
        return -1
    return 0


def _nearest(items, x, limit):
    best = None
    for item in items:
        gap = abs(item.x - x)
        if gap <= limit and (best is None or gap < best[0]):
            best = (gap, item)
    return best[1] if best else None


def stems_and_beams(paths):
    """Short verticals are stems, thin quads are beams."""
    return paths['stems'], paths['beams']


def duration_of(head, stems, beams, flags, dots, space):
    shape = STEP_GLYPHS[head.char]
    if shape in ('whole', 'diamondwhole'):
        base = Fraction(4)
    elif shape in ('half', 'diamondhalf'):
        base = Fraction(2)
    else:
        stem = _nearest(stems, head.left, .25 * space) or _nearest(stems, head.right, .25 * space)
        count = 0
        if stem is not None:
            count = sum(1 for beam in beams
                        if min(p[0] for p in beam) - .5 * space <= stem.x <= max(p[0] for p in beam) + .5 * space
                        and stem.top - .8 * space <= (min(p[1] for p in beam) + max(p[1] for p in beam)) / 2 <= stem.bottom + .8 * space)
            if not count:
                up = abs(stem.top - head.y) > abs(stem.bottom - head.y)
                tip = stem.top if up else stem.bottom
                facing = -1 if up else 1
                count = max([pair[0] for flag in flags if pair_ok(flag, tip, facing, stem, space)
                             for pair in [FLAGS[flag.char]]] or [0])
        base = Fraction(1, 2 ** count)
    dots = sum(1 for dot in dots if 0 < dot.left - head.right <= .9 * space and abs(dot.y - head.y) <= .7 * space)
    for _ in range(min(dots, 3)):
        base = base + base / 2
    return base


def pair_ok(flag, tip, facing, stem, space):
    pair = FLAGS[flag.char]
    return pair[1] == facing and abs(flag.y - tip) <= 1.3 * space and abs(flag.x - stem.x) <= 1.1 * space


def assign_onsets(events, meter: Fraction, left: float, right: float):
    """Lay events out in printed order; x only decides the first onset.

    Engravers space chords by duration, not linearly in time, so cumulative
    durations are the primary signal and x resolves an initial rest.
    """
    if not events:
        return events
    total = sum(event.duration for event in events)
    first = events[0]
    estimate = Fraction(round(((first.x - left) / max(right - left, 1)) * meter * 4), 4)
    shift = min(max(estimate, Fraction(0)), max(meter - total, Fraction(0)))
    cursor = shift
    for event in events:
        event.onset = cursor
        cursor += event.duration
    return events


def measure_fill(events):
    return sum(event.duration for event in events)


def tuplet_scale(events, meter, tuplet):
    """Spread a printed tuplet run over the space it occupies."""
    if not tuplet or not events:
        return None
    total = measure_fill(events)
    if total == meter or not total:
        return None
    ratio = meter / total
    if not (Fraction(1, 2) <= ratio <= Fraction(2, 1)):
        return None
    for event in events:
        event.duration *= ratio
    return ratio


# ---------------------------------------------------------------- PDF reading

@dataclass
class PagePaths:
    stems: list             # (x, top, bottom)
    beams: list             # four corner points
    rules: list             # (y, left, right) staff lines, for staff detection


def read_page(document, page_number: int):
    """Glyphs and drawn geometry of one engraved page (page points, y down)."""
    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    textpage = page.get_textpage()
    glyphs = []
    for index in range(textpage.count_chars()):
        char = raw.FPDFText_GetUnicode(textpage, index)
        font, flags = create_string_buffer(72), c_int()
        if not raw.FPDFText_GetFontInfo(textpage, index, font, len(font), byref(flags)):
            continue
        if font.value.split(b'+')[-1] != b'Leland':
            continue
        left, bottom, right, top = textpage.get_charbox(index)
        origin_y = None
        if char in ACCIDENTALS:
            x, y = c_double(), c_double()
            if raw.FPDFText_GetCharOrigin(textpage, index, byref(x), byref(y)):
                origin_y = height - y.value
        glyphs.append(Glyph(char, left, right, height - top, height - bottom, origin_y))
    textpage.close()

    rows, stems, beams = defaultdict(list), [], []
    for obj in page.get_objects(max_depth=1):
        if obj.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        count = raw.FPDFPath_CountSegments(obj)
        fill, stroke = c_int(), c_int()
        if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)):
            continue
        left, bottom, right, top = obj.get_bounds()
        x0, y0, x1, y1 = left, height - top, right, height - bottom
        width, tall = x1 - x0, y1 - y0
        if count == 2 and stroke.value and not fill.value:
            if width > 300 and tall < 30:
                rows[round(y0, 1)].append((x0, x1))
            elif width <= 40 and tall >= 40:
                # Both stems and barlines are thin stroked verticals here. A stem
                # is one line wide (about 1/2 space); a barline is twice that.
                stems.append(_Stroke((x0 + x1) / 2, y0, y1, right=x1))
        # A beam is a filled quadrilateral; a slanted one has a tall bounding
        # box, so bound it by its slope (rise over run), not by its height.
        elif fill.value and not stroke.value and count == 4 and width > 40 and tall < 70 + .5 * width:
            points = []
            for index in range(count):
                segment = raw.FPDFPath_GetPathSegment(obj, index)
                x, y = c_float(), c_float()
                raw.FPDFPathSegment_GetPoint(segment, byref(x), byref(y))
                px, py = obj.get_matrix().on_point(x.value, y.value)
                points.append((px, height - py))
            beams.append(points)
    page.close()
    return glyphs, rows, stems, beams


@dataclass(frozen=True)
class _Stroke:
    x: float
    top: float
    bottom: float
    right: float = 0.0

    @property
    def y(self):
        return (self.top + self.bottom) / 2

    @property
    def width(self):
        return max(0.0, self.right - self.x)


# ------------------------------------------------------------------- assembly

def _barline_columns(ink, staves, scale: float) -> list[float]:
    """Columns where all five lines of a staff are dark: a barline, not a stem.

    Barlines are drawn through the whole system; stems never cover all five
    staff lines, so testing the line rows themselves separates them. Runs a few
    pixels wide are one barline, so adjacent columns are merged.
    """
    import numpy as np

    staff = staves[0]
    # Rasterise and rounding move a line by a pixel; take the darkest of three
    # adjacent rows so a one-pixel offset cannot erase a whole barline.
    rows = []
    for k in range(5):
        y = int(round((staff.top + k * staff.space) * scale))
        band = ink[max(0, y - 1): y + 2]
        rows.append(band.any(axis=0) if len(band) else np.zeros(ink.shape[1], bool))
    dark = np.logical_and.reduce(rows)
    runs, start = [], None
    for index, value in enumerate(dark):
        if value and start is None:
            start = index
        elif not value and start is not None:
            runs.append((start, index - 1))
            start = None
    if start is not None:
        runs.append((start, len(dark) - 1))
    merged = []
    for a, b in runs:
        if b - a > 20:
            continue
        x = (a + b) / 2
        if merged and x - merged[-1] <= 40:
            merged[-1] = (merged[-1] + x) / 2
        else:
            merged.append(x)
    return [round(x / scale, 1) for x in merged]


def _staff_key(glyphs, staff):
    s = staff.space
    clefs = [g for g in glyphs if g.char in CLEFS
             and staff.left - 4 * s <= g.left <= staff.left + 9 * s
             and staff.top - 2.5 * s <= g.y <= staff.bottom + 2.5 * s]
    clefs.sort(key=lambda g: g.left)
    clef = clefs[0] if clefs else None
    name = CLEFS[clef.char] if clef else 'G'
    start = clef.right if clef else staff.left
    zone = [g for g in glyphs if g.char in ACCIDENTALS
            and start - .2 * s <= g.left <= staff.left + 14 * s
            and staff.top - 3 * s <= g.y <= staff.bottom + 3 * s]
    sharps = sum(1 for g in zone if g.char == 0xE262)
    flats = sum(1 for g in zone if g.char in (0xE260, 0xE264))
    fifths = min(7, sharps) if sharps and not flats else -min(7, flats) if flats and not sharps else 0
    return name, fifths


def _stem_attached(head, stems, space):
    """The stem whose x is the head's edge and whose span covers the head."""
    best = None
    for stem in stems:
        # Stroke width here is half the drawn width: stems ~8.3 pt,
        # barlines ~14.9 pt at this size (space 82.7).
        if stem.width > .14 * space:
            continue  # a barline, not a stem
        if not 1.5 * space <= stem.bottom - stem.top <= 11 * space:
            continue
        # The charbox is wider than the ink: its centre is the printed notehead,
        # and the stem is drawn at the head's left or right edge (half a head
        # width away), not at the outer box edge.
        gap = min(abs(head.left - stem.x), abs(head.right - stem.x))
        if gap <= 1.05 * space and stem.top - .35 * space <= head.y <= stem.bottom + .35 * space:
            if best is None or gap < best[0]:
                best = (gap, stem)
    return best[1] if best else None


def _beam_y(beam, x):
    """Centre of a (possibly slanted) beam quadrilateral at column x."""
    left = sorted(beam, key=lambda point: point[0])[:2]
    right = sorted(beam, key=lambda point: point[0])[2:]
    lx, ly = sum(p[0] for p in left) / 2, sum(p[1] for p in left) / 2
    rx, ry = sum(p[0] for p in right) / 2, sum(p[1] for p in right) / 2
    if rx - lx < 1e-6:
        return ly
    t = min(1.0, max(0.0, (x - lx) / (rx - lx)))
    return ly + t * (ry - ly)


def _beam_levels(stem, beams, space):
    total = 0
    for beam in beams:
        xs = [p[0] for p in beam]
        if not min(xs) - .5 * space <= stem.x <= max(xs) + .5 * space:
            continue
        if not stem.top - .9 * space <= _beam_y(beam, stem.x) <= stem.bottom + .9 * space:
            continue
        total += 1
    return total


def _duration(head, glyphs, stems, beams, space):
    shape = STEP_GLYPHS[head.char]
    if shape in ('whole', 'diamondwhole'):
        base = Fraction(4)
    elif shape in ('half', 'diamondhalf'):
        base = Fraction(2)
    else:
        stem = _stem_attached(head, stems, space)
        count = 0
        if stem is not None:
            count = _beam_levels(stem, beams, space)
            if not count:
                # y grows downwards: a head near the stem's bottom has the stem
                # up and the flag at its top. SMuFL flags: odd code point
                # (flag8thDown, 0xE241...) hangs from a down-stem.
                # In a chord the stem starts at the head farthest from the
                # tip, so its midpoint says nothing; the tip is the end with
                # no head on it.
                ends = [g.y for g in glyphs if g.char in STEP_GLYPHS
                        and abs(g.x - stem.x) <= 1.6 * space and stem.top - space <= g.y <= stem.bottom + space]
                at_top = any(abs(y - stem.top) <= .6 * space for y in ends)
                at_bottom = any(abs(y - stem.bottom) <= .6 * space for y in ends)
                up = at_bottom and not at_top if at_top != at_bottom else head.y > stem.y
                tip = stem.top if up else stem.bottom
                facing = -1 if up else 1
                for glyph in glyphs:
                    pair = FLAGS.get(glyph.char)
                    # A flag glyph spans the stem from its tip towards the head;
                    # its box, not its centre, reaches the tip.
                    if pair and pair[1] == facing and glyph.top - 1.3 * space <= tip <= glyph.bottom + 1.3 * space \
                            and abs(glyph.left - stem.x) <= 1.1 * space:
                        count = max(count, pair[0])
        base = Fraction(1, 2 ** count)
    # Each dot adds half of the previous addition: 1 + 1/2 + 1/4 for two dots.
    add = base
    for _ in range(_dot_count(head, glyphs, stems, space)):
        add /= 2
        base += add
    return base


def _dot_count(head, glyphs, stems, space):
    """Augmentation dots after a head: dot columns, not dot glyphs.

    In a chord the dots stand in one column right of the rightmost head (a
    second interval pushes a head to the other side of the stem), and a
    head on a line takes the dot in the space next to it, so one head can sit
    half a space from two dots of the same column. Count columns that chain
    rightwards from the chord edge.
    """
    right = head.right
    stem = _stem_attached(head, stems, space)
    if stem is not None:
        for other in glyphs:
            # Only heads in the stem's column can share it.
            if other.char in STEP_GLYPHS and abs(other.x - stem.x) <= 1.6 * space \
                    and stem.top - space <= other.y <= stem.bottom + space \
                    and _stem_attached(other, stems, space) == stem:
                right = max(right, other.right)
    columns = sorted({round(g.left / (.3 * space)) for g in glyphs if g.char == DOT
                      and abs(g.y - head.y) <= .7 * space and g.left > right - .1 * space})
    count, edge = 0, right
    for column in columns:
        left = column * .3 * space
        if left - edge > .9 * space or count == 3:
            break
        count += 1
        edge = left + .3 * space
    return count


def read_staff(staff, glyphs, stems, beams, bars, page_scale: float = 1.0) -> StaffMusic:
    s = staff.space
    music = StaffMusic(staff)
    if staff.clef == 'perc':
        music.measures = [[] for _ in range(max(1, len(bars) - 1))]
        music.issues.append('打击乐谱表需按鼓组规则读取')
        return music
    heads = [g for g in glyphs if g.char in STEP_GLYPHS
             and staff.left - 1.5 * s <= g.left <= staff.right
             and staff.top - 6 * s <= g.y <= staff.bottom + 6 * s]
    rests = [g for g in glyphs if g.char in RESTS
             and staff.left - 1.5 * s <= g.left <= staff.right
             and staff.top - 3 * s <= g.y <= staff.bottom + 3 * s]
    marks = [g for g in glyphs if g.char in ACCIDENTALS
             and staff.left - 1.5 * s <= g.left <= staff.right
             and staff.top - 3 * s <= g.y <= staff.bottom + 3 * s]
    edges = [staff.left] + [x for x in bars if staff.left + .8 * s < x < staff.right - .8 * s] + [staff.right]
    edges = sorted(set(round(x, 1) for x in edges))
    local: dict[int, int] = {}
    for measure in range(len(edges) - 1):
        left, right = edges[measure], edges[measure + 1]
        inside = lambda g: left <= g.x < right
        bar_heads = sorted([g for g in heads if inside(g)], key=lambda g: (g.x, -g.y))
        bar_rests = sorted([g for g in rests if inside(g)], key=lambda g: g.x)
        events = []
        for glyph in bar_heads:
            step, octave = pitch_at(staff, glyph.y)
            alter = key_alter(step, staff.fifths)
            if step in local:
                alter = local[step]
            for mark in marks:
                if mark.left < glyph.left and abs(mark.y - glyph.y) <= .55 * s \
                        and glyph.left - mark.right <= 1.8 * s:
                    alter = ACCIDENTALS[mark.char]
                    local[step] = alter
            events.append(Event('note', glyph.x, _duration(glyph, glyphs, stems, beams, s),
                                step=step, octave=octave, alter=alter))
        for glyph in bar_rests:
            events.append(Event('rest', glyph.x, RESTS[glyph.char]))
        events.sort(key=lambda e: (e.x, -1 if e.kind == 'rest' else 0))
        assign_onsets(events, staff.meter, left, right)
        music.measures.append(events)
        if measure == 0:
            continue
        fill = measure_fill(events)
        if fill != staff.meter and events:
            music.issues.append(
                f'第 {measure + 1} 小节读出 {float(fill):g} 拍，拍号要求 {float(staff.meter):g} 拍')
    return music


def page_barlines(document, page_number: int, staves, scale: float = 1.0) -> dict[int, list[float]]:
    """Barline columns per system, in page points.

    Printed barlines cross every staff of a system, so a column is a barline
    only when all five lines of every staff in that system are dark there.
    Clef, key and time-signature columns are dense too, so the header - from
    the staff start to where the first note can sit - is excluded.
    """
    import numpy as np

    image = document[page_number - 1].render(scale=scale).to_pil().convert('L')
    ink = np.asarray(image) < 128
    systems: dict[int, list] = defaultdict(list)
    for staff in staves:
        systems[staff.system].append(staff)
    result = {}
    for number, group in systems.items():
        votes = np.zeros(ink.shape[1], int)
        for staff in group:
            dark = np.ones(ink.shape[1], bool)
            for k in range(5):
                y = int(round((staff.top + k * staff.space) * scale))
                band = ink[max(0, y - 1): y + 2]
                dark &= band.any(axis=0) if len(band) else np.zeros(ink.shape[1], bool)
            votes += dark
        # Some parts draw their own short barlines instead of one line through
        # the system, so require most staves rather than all of them.
        needed = 1 if len(group) == 1 else max(2, -(-3 * len(group) // 5))
        dark = votes >= needed
        runs, start = [], None
        for index, value in enumerate(dark):
            if value and start is None:
                start = index
            elif not value and start is not None:
                runs.append((start, index - 1))
                start = None
        if start is not None:
            runs.append((start, len(dark) - 1))
        left = min(staff.left for staff in group)
        space = group[0].space
        header = (left + 9.5 * space) * scale
        merged = []
        for a, b in runs:
            if b - a > 25:
                continue
            x = (a + b) / 2
            if x <= header:
                continue  # clef, key or time signature sits here
            if merged and x - merged[-1] <= 40:
                merged[-1] = (merged[-1] + x) / 2
            else:
                merged.append(x)
        result[number] = [round(x / scale, 1) for x in merged]
    return result


def read_page_score(document, page_number: int, scale: float = 1.0) -> list[StaffMusic]:
    glyphs, rows, stems, beams = read_page(document, page_number)
    staves = staff_boxes(rows)
    if not staves:
        return []
    system_groups(staves)
    bars = page_barlines(document, page_number, staves, scale)
    out = []
    for staff in staves:
        staff.clef, staff.fifths = _staff_key(glyphs, staff)
        out.append(read_staff(staff, glyphs, stems, beams, bars.get(staff.system, [])))
    return out


def printed_part_labels(document, page_number: int, limit: float) -> list[tuple[float, str]]:
    """(baseline y, text) for every instrument label left of `limit`.

    MuseScore writes each character of a label with its own box, and box height
    differs between letters with ascenders and descenders, so grouping by box
    centre splits "Electric Guitar" into pieces. The character origin is the
    baseline and is identical for every character of one label.
    """
    from ctypes import c_double, create_string_buffer

    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    textpage = page.get_textpage()
    chars = []
    for index in range(textpage.count_chars()):
        font, flags = create_string_buffer(72), c_int()
        if not raw.FPDFText_GetFontInfo(textpage, index, font, len(font), byref(flags)):
            continue
        if not font.value.decode('latin1').split('+')[-1].startswith('Edwin'):
            continue
        left, _, _, _ = textpage.get_charbox(index)
        if left > limit:
            continue
        x, y = c_double(), c_double()
        if not raw.FPDFText_GetCharOrigin(textpage, index, byref(x), byref(y)):
            continue
        chars.append((chr(raw.FPDFText_GetUnicode(textpage, index)), left, height - y.value))
    textpage.close()
    chars.sort(key=lambda char: char[2])
    lines, current = [], []
    for char in chars:
        if current and abs(char[2] - current[-1][2]) <= 1.5:
            current.append(char)
        else:
            if current:
                lines.append(current)
            current = [char]
    if current:
        lines.append(current)
    return [(sum(char[2] for char in line) / len(line),
             "".join(char[0] for char in sorted(line, key=lambda char: char[1])).strip())
            for line in lines if len(line) > 1]


def printed_part_names(document, page_number: int, staves) -> list[str]:
    """Label per staff; a grand staff's single label names both its staves."""
    if not staves:
        return []
    space = staves[0].space
    labels = printed_part_labels(document, page_number,
                                 min(staff.left for staff in staves) - .25 * space)
    names = ['' for _ in staves]
    # A label sits on the vertical centre of the staff or staff pair it names.
    for index, staff in enumerate(staves):
        centre = (staff.top + staff.bottom) / 2
        near = sorted(labels, key=lambda item: abs(item[0] - centre))
        if near and abs(near[0][0] - centre) <= 1.0 * space:
            names[index] = near[0][1]
    for index in range(len(staves) - 1):
        if names[index] and names[index + 1]:
            continue
        pair = (staves[index].top + staves[index + 1].bottom) / 2
        near = sorted(labels, key=lambda item: abs(item[0] - pair))
        if near and abs(near[0][0] - pair) <= 1.1 * space:
            names[index] = names[index] or near[0][1]
            names[index + 1] = names[index + 1] or near[0][1]
    return names


INSTRUMENT_ALIASES = {
    'vo': 'Voice', 'voice': 'Voice', 'vocal': 'Voice',
    'fl': 'Flute', 'flute': 'Flute',
    'synth': 'Crystal Synthesizer', 'snth': 'Synth', 'crystalsynthesizer': 'Crystal Synthesizer',
    'crystalsynth': 'Crystal Synthesizer',
    'elpno': 'Electric Piano', 'electricpiano': 'Electric Piano', 'ep': 'Electric Piano',
    'piano': 'Piano',
    'elguit': 'Electric Guitar', 'electricguitar': 'Electric Guitar', 'guit': 'Electric Guitar',
    'elb': 'Electric Bass', 'electricbass': 'Electric Bass', 'bass': 'Electric Bass',
    'dset': 'Drumset', 'drums': 'Drumset', 'drumset': 'Drumset',
    'hdclp': 'Hand Clap',
}


def instrument_name(text: str) -> str:
    """Printed abbreviation -> one stable instrument name."""
    key = ''.join(ch for ch in (text or '').lower() if ch.isalpha())
    if key in INSTRUMENT_ALIASES:
        return INSTRUMENT_ALIASES[key]
    for alias, name in INSTRUMENT_ALIASES.items():
        if key.startswith(alias):
            return name
    return (text or '').strip().rstrip('.')


def _brace_spans(document, page_number: int):
    """(top, bottom, left) for every printed brace glyph, in page points."""
    from ctypes import create_string_buffer

    from pypdfium2 import raw

    page = document[page_number - 1]
    height = page.get_size()[1]
    textpage = page.get_textpage()
    try:
        spans = []
        for index in range(textpage.count_chars()):
            font, flags = create_string_buffer(72), c_int()
            if not raw.FPDFText_GetFontInfo(textpage, index, font, len(font), byref(flags)):
                continue
            if font.value.decode('latin1').split('+')[-1] != 'Leland':
                continue
            if chr(raw.FPDFText_GetUnicode(textpage, index)) != '\x00':
                continue
            left, bottom, right, top = textpage.get_charbox(index)
            spans.append((height - top, height - bottom, left))
    finally:
        textpage.close()
    return spans


def staff_own_labels(document, page_number: int, staves) -> list[bool]:
    """Whether each staff carries its own label on its vertical centre.

    A keyboard's label sits between its two staves; a single-staff instrument's
    label sits on its own staff. Two neighbouring staves that each carry a label
    are two instruments, whatever brace is drawn beside them.
    """
    if not staves:
        return []
    space = staves[0].space
    labels = printed_part_labels(document, page_number,
                                 min(staff.left for staff in staves) - .25 * space)
    return [any(abs(y - staff.center) <= 1.0 * space for y, _ in labels) for staff in staves]


def brace_openers(document, page_number: int, staves) -> set[int]:
    """Staff indices where a printed brace begins.

    A staff that opens a brace belongs to a multi-staff instrument even when
    its other staff is hidden because it is empty; that tells two instruments
    printed under the same label apart (a lead synth and a pad synth).
    """
    if not staves:
        return set()
    space = staves[0].space
    left_edge = min(staff.left for staff in staves)
    return {index for index, staff in enumerate(staves)
            for top, bottom, left in _brace_spans(document, page_number)
            if 60 <= bottom - top <= 2400 and left <= left_edge + 30 * space
            and abs(top - staff.top) <= .5 * space}


def brace_pairs(document, page_number: int, staves, own_labels=None) -> list[tuple[int, int]]:
    """Staff index pairs joined by a printed brace (one keyboard instrument).

    MuseScore draws the brace as SMuFL U+0000 in the Leland font, from just
    above the upper staff to just below the lower one. A brace belongs to
    exactly one pair of staves, so sort every candidate by how tightly it fits
    and give each staff at most one brace.

    When MuseScore hides an instrument's empty second staff, its brace still
    spans two staves and reaches the next visible one, so braces form a chain
    (synth, synth, piano RH, piano LH all overlapped). `own_labels` breaks the
    chain: a pair whose staves are each labelled is two instruments.
    """
    if len(staves) < 2:
        return []
    spans = _brace_spans(document, page_number)
    space = staves[0].space
    left_edge = min(staff.left for staff in staves)
    own_labels = own_labels or [False] * len(staves)
    candidates = []
    for top, bottom, left in spans:
        if not 60 <= bottom - top <= 2400 or left > left_edge + 30 * space:
            continue
        for first in range(len(staves) - 1):
            a, b = staves[first], staves[first + 1]
            # A brace starts at the upper staff's top line and ends at the lower
            # staff's bottom line. A tolerance of two spaces let a brace for the
            # pair below also match the pair above, which paired a synth's top
            # staff with the next instrument's staff. Half a space is exact for
            # an engraved brace and leaves no cross-pair ambiguity.
            if abs(top - a.top) > .5 * space or abs(bottom - b.bottom) > .5 * space:
                continue
            if own_labels[first] and own_labels[first + 1]:
                continue
            error = abs(top - a.top) + abs(bottom - b.bottom)
            # An unlabelled staff under the brace is the stronger evidence of a
            # grand staff than a fraction of a point of fit.
            labelled = int(own_labels[first]) + int(own_labels[first + 1])
            candidates.append((labelled, error, first, first + 1))
    candidates.sort()
    taken, pairs = set(), []
    for _, _, first, second in candidates:
        if first in taken or second in taken:
            continue
        taken.update((first, second))
        pairs.append((first, second))
    return pairs


def instrument_rows(document, page_number: int, staves, groups) -> list[list[tuple[str, list[int]]]]:
    """Per system, the instruments and which staves belong to each."""
    rows = []
    for group in groups:
        local = brace_pairs(document, page_number, group,
                            staff_own_labels(document, page_number, group))
        pairs = {(staves.index(group[i]), staves.index(group[j])) for i, j in local}
        # Labels are truncated by a page-wide limit when systems start at
        # different x positions, so take this system's own left margin.
        labels = {staves.index(staff): name for staff, name in
                  zip(group, printed_part_names(document, page_number, group))}
        instruments, index = [], 0
        while index < len(group):
            staff = group[index]
            if index + 1 < len(group) and (staves.index(staff), staves.index(group[index + 1])) in pairs:
                name = labels.get(staves.index(staff), '') or labels.get(staves.index(group[index + 1]), '')
                instruments.append((name, [staves.index(staff), staves.index(group[index + 1])]))
                index += 2
                continue
            instruments.append((labels.get(staves.index(staff), ''), [staves.index(staff)]))
            index += 1
        rows.append(instruments)
    return rows
