"""Match printed vector arpeggio marks to homr's chord coordinates."""
from __future__ import annotations

from collections import Counter, defaultdict
from ctypes import byref, c_float, c_int
from dataclasses import dataclass
from fractions import Fraction
from statistics import mean, median
from typing import Literal
from xml.etree import ElementTree as ET

from .omr_text import note_position, parse_keep_comments

Direction = Literal["up", "down"]


@dataclass(frozen=True)
class Box:
    left: float
    top: float
    right: float
    bottom: float

    @property
    def width(self) -> float:
        return self.right - self.left

    @property
    def height(self) -> float:
        return self.bottom - self.top

    @property
    def center_x(self) -> float:
        return (self.left + self.right) / 2


@dataclass(frozen=True)
class Arrow:
    box: Box
    direction: Direction


@dataclass(frozen=True)
class Roll:
    box: Box
    interline: float
    direction: Direction | None


def _bounds(points: list[tuple[float, float]]) -> Box:
    x, y = zip(*points)
    return Box(min(x), min(y), max(x), max(y))


def _is_wave(points: list[tuple[float, float]], box: Box) -> bool:
    """One narrow S-shaped contour, with opposing lobes and centered ends."""
    if not .40 < box.width / box.height < .80:
        return False
    normalized = [((x - box.left) / box.width, (y - box.top) / box.height) for x, y in points]
    left = mean(y for x, y in normalized if x < .12)
    right = mean(y for x, y in normalized if x > .88)
    high, low = sorted((left, right))
    return (.19 < high < .43 and .57 < low < .81
            and all(.23 < x < .77 for x, y in normalized if y < .07 or y > .93))


def _triangle(points: list[tuple[float, float]], box: Box) -> Arrow | None:
    if len(points) == 4 and points[0] == points[-1]:
        points = points[:-1]
    if len(points) != 3 or not .55 < box.width / box.height < 2.4:
        return None
    a, b, c = sorted(points, key=lambda point: point[1])
    if b[1] - a[1] < .08 * box.height:
        base, tip, direction = (a, b), c, "down"
    elif c[1] - b[1] < .08 * box.height:
        base, tip, direction = (b, c), a, "up"
    else:
        return None
    if abs(base[0][0] - base[1][0]) < .90 * box.width or abs(tip[0] - box.center_x) > .14 * box.width:
        return None
    return Arrow(box, direction)


def _outline(path, transform, pdfium) -> tuple[list[tuple[float, float]], list[int]]:
    count = pdfium.FPDFPath_CountSegments(path)
    if not (3 <= count <= 4 or 16 <= count <= 90):
        return [], []
    fill, stroke = c_int(), c_int()
    if not pdfium.FPDFPath_GetDrawMode(path, byref(fill), byref(stroke)) or not fill.value or stroke.value:
        return [], []
    matrix = path.get_matrix()
    points, kinds = [], []
    for index in range(count):
        segment = pdfium.FPDFPath_GetPathSegment(path, index)
        x, y = c_float(), c_float()
        if not pdfium.FPDFPathSegment_GetPoint(segment, byref(x), byref(y)):
            return [], []
        points.append(transform(*matrix.on_point(x.value, y.value)))
        kinds.append(pdfium.FPDFPathSegment_GetType(segment))
    if kinds.count(pdfium.FPDF_SEGMENT_MOVETO) != 1:
        return [], []
    return points, kinds


def _read_shapes(document, page_number: int, size: tuple[int, int]) -> tuple[list[Box], list[Arrow]]:
    from pypdfium2 import raw as pdfium

    page = document[page_number - 1]
    try:
        # Coro rasterizes the PDF's media box. Skip non-upright PDF pages and
        # unsupported form objects rather than guessing their coordinate maps.
        if page.get_rotation() != 0:
            return [], []
        left, bottom, right, top = page.get_mediabox()
        sx, sy = size[0] / (right - left), size[1] / (top - bottom)

        def transform(x, y):
            return (x - left) * sx, (top - y) * sy

        waves, arrows = [], []
        for path in page.get_objects(filter=[pdfium.FPDF_PAGEOBJ_PATH], max_depth=1):
            points, kinds = _outline(path, transform, pdfium)
            if not points:
                continue
            box = _bounds(points)
            if box.width <= 0 or box.height <= 0:
                continue
            if kinds.count(pdfium.FPDF_SEGMENT_BEZIERTO) >= 12 and _is_wave(points, box):
                waves.append(box)
            elif len(points) <= 4 and pdfium.FPDF_SEGMENT_BEZIERTO not in kinds:
                arrow = _triangle(points, box)
                if arrow is not None:
                    arrows.append(arrow)
        return waves, arrows
    finally:
        page.close()


def _continues(previous: Box, wave: Box) -> bool:
    return (abs(wave.center_x - previous.center_x) <= .16 * previous.width
            and .88 < wave.width / previous.width < 1.12
            and .88 < wave.height / previous.height < 1.12
            and .77 < (wave.top - previous.top) / previous.height < 1.12)


def _touches_tip(arrow: Arrow, wave: Box) -> bool:
    tip = arrow.box
    if not (abs(wave.center_x - tip.center_x) <= .13 * wave.width
            and .70 < tip.width / wave.width < 1.40
            and .25 < tip.height / wave.height < .78):
        return False
    if arrow.direction == "down":
        gap = tip.top - wave.bottom
    else:
        gap = wave.top - tip.bottom
    return -.14 < gap / wave.height < .12


def _rolls(waves: list[Box], arrows: list[Arrow]) -> list[Roll]:
    groups: list[list[Box]] = []
    for wave in sorted(waves, key=lambda item: item.top):
        preceding = [group for group in groups if _continues(group[-1], wave)]
        if len(preceding) == 1:
            preceding[0].append(wave)
        else:
            groups.append([wave])
    marks = []
    for group in groups:
        if len(group) < 2:
            continue
        first, last = group[0], group[-1]
        spacing = 2 * (last.top - first.top) / (len(group) - 1)
        tips = [a for a in arrows if _touches_tip(a, last if a.direction == "down" else first)]
        if len(tips) > 1:
            continue
        top, bottom = first.top, last.bottom
        direction = None
        if tips:
            top, bottom = min(top, tips[0].box.top), max(bottom, tips[0].box.bottom)
            direction = tips[0].direction
        marks.append(Roll(Box(first.left, top, first.right, bottom), spacing, direction))
    return marks


@dataclass(frozen=True)
class Chord:
    part: str | None
    measure: str | None
    onset: Fraction
    notes: tuple[ET.Element, ...]
    positions: tuple[tuple[float, float], ...]


def _pitched_chords(root: ET.Element):
    for part in root.findall("part"):
        divisions = Fraction(1)
        for measure in part.findall("measure"):
            groups = []
            cursor = Fraction()
            current = None
            for element in measure:
                if element.tag == "attributes":
                    divisions = Fraction(element.findtext("divisions", str(divisions)))
                if element.tag in {"forward", "backup"}:
                    distance = Fraction(element.findtext("duration", "0")) / divisions
                    cursor += distance if element.tag == "forward" else -distance
                    current = None
                if element.tag != "note":
                    continue
                if element.find("chord") is None:
                    current = [element]
                    groups.append((cursor, current))
                    cursor += Fraction(element.findtext("duration", "0")) / divisions
                elif current is not None:
                    current.append(element)
            for onset, group in groups:
                if len(group) < 2:
                    continue
                if any(note.find("pitch") is None or note.find("grace") is not None for note in group):
                    continue
                if len({(note.findtext("staff", "1"), note.findtext("voice", "1")) for note in group}) != 1:
                    continue
                positions = tuple(pos for note in group if (pos := note_position(note)) is not None)
                if len(positions) == len(group):
                    yield Chord(part.get("id"), measure.get("number"), onset, tuple(group), positions)


def _fits(mark: Roll, chord: Chord) -> bool:
    xs, ys = zip(*chord.positions)
    center_x = median(xs)
    step = mark.interline
    return (.06 < (center_x - mark.box.right) / step < 2.3
            and median(abs(x - center_x) for x in xs) < .90 * step
            and max(ys) - min(ys) >= .35 * step
            and abs(min(ys) - mark.box.top) < 1.30 * step
            and abs(max(ys) - mark.box.bottom) < 1.05 * step)


def _append_arpeggiate(note: ET.Element, direction: Direction | None) -> None:
    notations = note.find("notations")
    if notations is None:
        notations = ET.Element("notations")
        insert_at = next((index for index, child in enumerate(note) if child.tag in {"lyric", "play", "listen"}), len(note))
        note.insert(insert_at, notations)
    ET.SubElement(notations, "arpeggiate", {"direction": direction} if direction else {})


def _apply_rolls(xml: str, marks: list[Roll]) -> tuple[str, dict]:
    matches = []
    evidence = {"sourcesDetected": len(marks), "chordsMatched": 0, "chordsAdded": 0, "directionsAdded": 0,
                "separateRolls": 0, "matches": matches}
    if not marks:
        return xml, evidence
    root = parse_keep_comments(xml)
    chords = list(_pitched_chords(root))
    candidates = [[i for i, chord in enumerate(chords) if _fits(mark, chord)] for mark in marks]
    claims = Counter(index for hits in candidates for index in hits)
    simultaneous = defaultdict(list)
    for mark, hits in zip(marks, candidates):
        if len(hits) != 1 or claims[hits[0]] != 1:
            continue
        chord = chords[hits[0]]
        existing = [item for note in chord.notes for item in note.findall("notations/arpeggiate")]
        marked_non_roll = any(note.find("notations/non-arpeggiate") is not None for note in chord.notes)
        action = "retained"
        if marked_non_roll:
            action = "retained-non-arpeggiate"
        elif not existing:
            for note in chord.notes:
                _append_arpeggiate(note, mark.direction)
            evidence["chordsAdded"] += 1
            evidence["directionsAdded"] += int(mark.direction is not None)
            action = "added"
        elif mark.direction and all(not item.get("direction") for item in existing):
            for item in existing:
                item.set("direction", mark.direction)
            evidence["directionsAdded"] += 1
            action = "direction-added"
        matches.append({"partId": chord.part, "measure": chord.measure, "staff": chord.notes[0].findtext("staff", "1"),
                        "box": [round(mark.box.left), round(mark.box.top), round(mark.box.right), round(mark.box.bottom)],
                        "direction": mark.direction, "action": action})
        if not marked_non_roll:
            simultaneous[chord.part, chord.measure, chord.onset].append(chord)
    reserved = defaultdict(set)
    for chord in chords:
        key = chord.part, chord.measure, chord.onset
        for note in chord.notes:
            reserved[key].update(sign.get("number") for sign in note.findall("notations/arpeggiate") if sign.get("number"))
    for key, group in simultaneous.items():
        if len(group) < 2:
            continue
        # Two separate printed waves at one attack begin in parallel. Preserve explicit
        # MusicXML numbers; a single continuous cross-staff roll keeps its shared number.
        signs = [[e for note in chord.notes for e in note.findall("notations/arpeggiate")] for chord in group]
        unnumbered = [items for items in signs if items and all(e.get("number") is None for e in items)]
        numbers = [str(i) for i in range(1, 17) if str(i) not in reserved[key]]
        if len(numbers) >= len(unnumbered):
            for items, number in zip(unnumbered, numbers):
                for e in items:
                    e.set("number", number)
                evidence["separateRolls"] += 1
    evidence["chordsMatched"] = len(matches)
    if evidence["chordsAdded"] or evidence["directionsAdded"] or evidence["separateRolls"]:
        xml = ET.tostring(root, encoding="unicode")
    return xml, evidence


def apply_pdf_arpeggios(xml: str, document, page_number: int, size: tuple[int, int]) -> tuple[str, dict]:
    """Read native outline marks on one PDF page; `page_number` is 1-based.

    `size` is the original homr input image size. Homr's `imgpos` comments
    already use that coordinate space. The caller owns the PDF document.
    """
    waves, arrows = _read_shapes(document, page_number, size)
    return _apply_rolls(xml, _rolls(waves, arrows))
