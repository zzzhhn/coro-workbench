"""Read printed drum rhythms from SMuFL glyphs and vector stems/beams."""
from __future__ import annotations

from collections import Counter, defaultdict
from ctypes import byref, c_double, c_float, c_int, create_string_buffer
from dataclasses import dataclass
from fractions import Fraction
from xml.etree import ElementTree as ET


# MuseScore 3 standard kit. The two distinguishing glyph/position pairs are
# the open hat in the top space and the tambourine on the second-highest line.
# https://github.com/musescore/MuseScore/blob/v3.6.2/libmscore/drumset.cpp#L237-L259
LEGACY_KEYS = {
    ("normal", 7): 36, ("normal", 3): 38, ("diamond", 2): 54,
    ("x", -1): 42, ("x", 1): 46, ("x", 9): 44,
    ("x", -2): 49, ("x", 0): 51, ("x", 2): 59, ("diamond", 0): 53,
}
HEADS = {
    "\ue0a2": ("normal", 4), "\ue0a3": ("normal", 2), "\ue0a4": ("normal", 1),
    "\ue0a7": ("x", 4), "\ue0a8": ("x", 2), "\ue0a9": ("x", 1),
    "\ue0d8": ("diamond", 4), "\ue0d9": ("diamond", 2), "\ue0db": ("diamond", 1),
}
RESTS = {chr(0xe4e3 + i): Fraction(4, 2**i) for i in range(6)}
FLAGS = {chr(0xe240 + i): (i // 2 + 1, -1 if i % 2 == 0 else 1) for i in range(6)}
TYPE = {Fraction(4, 2**i): name for i, name in enumerate(("whole", "half", "quarter", "eighth", "16th", "32nd"))}
DOT = "\ue1e7"


@dataclass(frozen=True)
class Glyph:
    char: str
    left: float
    top: float
    right: float
    bottom: float
    origin: tuple[float, float]

    @property
    def center(self):
        return (self.left + self.right) / 2, (self.top + self.bottom) / 2


@dataclass(frozen=True)
class DrumGroup:
    x: float
    direction: int
    length: Fraction
    dots: int
    notes: tuple[tuple[str, int], ...]
    beams: tuple[tuple[int, str], ...] = ()
    points: tuple[tuple[float, float], ...] = ()


def _glyphs(textpage, transform, pdfium):
    found = []
    for index in range(textpage.count_chars()):
        char = chr(pdfium.FPDFText_GetUnicode(textpage, index))
        if not "\ue0a0" <= char <= "\ue0f9" and char not in RESTS and char not in FLAGS and char != DOT:
            continue
        font, flags = create_string_buffer(72), c_int()
        if not pdfium.FPDFText_GetFontInfo(textpage, index, font, len(font), byref(flags)):
            continue
        if font.value.split(b"+")[-1] != b"Leland":
            continue
        left, bottom, right, top = textpage.get_charbox(index)
        x, y = c_double(), c_double()
        if not pdfium.FPDFText_GetCharOrigin(textpage, index, byref(x), byref(y)):
            continue
        l, t = transform(left, top)
        r, b = transform(right, bottom)
        found.append(Glyph(char, l, t, r, b, transform(x.value, y.value)))
    return found


def _paths(page, transform, pdfium):
    stems, beams = [], []
    for path in page.get_objects(filter=[pdfium.FPDF_PAGEOBJ_PATH], max_depth=1):
        count = pdfium.FPDFPath_CountSegments(path)
        if count not in (2, 4, 5):
            continue
        fill, stroke = c_int(), c_int()
        if not pdfium.FPDFPath_GetDrawMode(path, byref(fill), byref(stroke)):
            continue
        matrix = path.get_matrix()
        points = []
        for i in range(count):
            segment = pdfium.FPDFPath_GetPathSegment(path, i)
            if pdfium.FPDFPathSegment_GetType(segment) == pdfium.FPDF_SEGMENT_BEZIERTO:
                break
            x, y = c_float(), c_float()
            if not pdfium.FPDFPathSegment_GetPoint(segment, byref(x), byref(y)):
                break
            points.append(transform(*matrix.on_point(x.value, y.value)))
        if len(points) != count:
            continue
        if count == 2 and stroke.value and abs(points[0][0] - points[1][0]) < .3:
            (x, y1), (_, y2) = points
            stems.append((x, min(y1, y2), max(y1, y2)))
        elif fill.value and not stroke.value and count >= 4:
            a, b, c, d = points[:4]
            if (abs(a[0] - d[0]) < .3 and abs(b[0] - c[0]) < .3
                    and abs(a[0] - b[0]) > 1):
                beams.append((a, b, c, d))
    return stems, beams


def read_vector_drums(document, page_number, size):
    import pypdfium2 as pdfium

    page = document[page_number - 1]
    width, height = page.get_size()

    def transform(x, y):
        return x * size[0] / width, (height - y) * size[1] / height

    textpage = page.get_textpage()
    try:
        return _glyphs(textpage, transform, pdfium.raw), *_paths(page, transform, pdfium.raw)
    finally:
        textpage.close()
        page.close()


def _stem_of(head, stems, spacing):
    _, y = head.center
    candidates = []
    for x, top, bottom in stems:
        if bottom - top < 1.4 * spacing or bottom - top > 7 * spacing:
            continue
        horizontal = min(abs(head.left - x), abs(head.right - x))
        if horizontal > .18 * spacing or not top - .55 * spacing < y < bottom + .55 * spacing:
            continue
        candidates.append((horizontal, (x, top, bottom)))
    if not candidates:
        return None
    candidates.sort()
    if len(candidates) > 1 and candidates[1][0] - candidates[0][0] < .12 * spacing:
        return None
    return candidates[0][1]


def _beam_ids(tip, direction, beams, spacing):
    x, y = tip
    distances = []
    for index, (a, b, c, d) in enumerate(beams):
        thickness = (abs(d[1] - a[1]) + abs(c[1] - b[1])) / 2
        if not .3 * spacing < thickness < .75 * spacing:
            continue
        if not min(a[0], b[0]) - .12 * spacing < x < max(a[0], b[0]) + .12 * spacing:
            continue
        fraction = (x - a[0]) / (b[0] - a[0])
        height = (a[1] + d[1]) / 2 * (1 - fraction) + (b[1] + c[1]) / 2 * fraction
        distance = (y - height) * direction / spacing
        if -.22 < distance < 1.95:
            distances.append((distance, index))
    distances.sort()
    if not distances or distances[0][0] > .32:
        return ()
    if any(not .48 < b[0] - a[0] < 1.05 for a, b in zip(distances, distances[1:])):
        return None
    return tuple(index for _, index in distances)


def decode_drum_system(staff, stacks, vector):
    """Return fully supported bars and the observed kit/layout signatures."""
    lines = [float(line.get("y")) for line in staff.findall("lines/line/point[1]")]
    if len(lines) != 5 or lines[-1] <= lines[0]:
        return [None] * len(stacks), Counter()
    top, spacing = lines[0], (lines[-1] - lines[0]) / 4
    if any(abs(y - top - i * spacing) > .15 * spacing for i, y in enumerate(lines)):
        return [None] * len(stacks), Counter()
    glyphs, stems, beams = vector
    bars, signature = [], Counter()
    for stack in stacks:
        left, right = float(stack.get("left")), float(stack.get("right"))
        zone = [g for g in glyphs if left < g.center[0] < right
                and top - 7 * spacing < g.center[1] < top + 10 * spacing]
        note_zone = [g for g in zone if top - 2.8 * spacing < g.center[1] < top + 5.4 * spacing]
        heads = []
        unsupported = False
        for glyph in note_zone:
            if not "\ue0a0" <= glyph.char <= "\ue0f9":
                continue
            distance = (glyph.center[1] - top) * 2 / spacing
            row = round(distance)
            if glyph.char not in HEADS or abs(distance - row) > .26:
                unsupported = True
                continue
            shape, _ = HEADS[glyph.char]
            signature[shape, row] += 1
            heads.append((glyph, shape, row))
        bars.append(None if unsupported else _decode_drum_bar(stack, heads, note_zone, zone, stems, beams, spacing, top))
    return bars, signature


def _decode_drum_bar(stack, heads, note_zone, zone, stems, beams, spacing, top):
    if not heads:
        return None
    if any((shape, row) not in LEGACY_KEYS for _, shape, row in heads):
        return None
    by_stem = defaultdict(list)
    for glyph, shape, row in heads:
        stem = _stem_of(glyph, stems, spacing)
        if stem is None or HEADS[glyph.char][1] >= 4:
            return None
        by_stem[stem].append((glyph, shape, row))
    groups = []
    dots = [glyph for glyph in note_zone if glyph.char == DOT]
    flags = [glyph for glyph in zone if glyph.char in FLAGS]
    for (x, y1, y2), chord in by_stem.items():
        centers = [g.center[1] for g, _, _ in chord]
        direction = -1 if min(centers) - y1 > y2 - max(centers) else 1
        tip = x, y1 if direction == -1 else y2
        ids = _beam_ids(tip, direction, beams, spacing)
        if ids is None:
            return None
        nflags = [FLAGS[g.char][0] for g in flags if FLAGS[g.char][1] == direction
                  and abs(g.origin[0] - x) < .17 * spacing
                  and abs(g.origin[1] - tip[1]) < .4 * spacing]
        if len(nflags) > 1 or ids and nflags:
            return None
        lengths = {HEADS[g.char][1] for g, _, _ in chord}
        if len(lengths) != 1:
            return None
        base = Fraction(lengths.pop(), 2 ** (nflags[0] if nflags else len(ids)))
        n_dots = max(sum(0 < d.center[0] - g.right < .78 * spacing
                         and abs(d.center[1] - g.center[1]) < .62 * spacing for d in dots)
                     for g, _, _ in chord)
        if base not in TYPE or n_dots > 2:
            return None
        beam_ends = []
        for index in ids:
            x1, x2 = sorted((beams[index][0][0], beams[index][1][0]))
            beam_ends.append((index, "forward hook" if x2 - x > x - x1 else "backward hook"))
        ordered = sorted(chord, key=lambda item: -item[2])
        groups.append(DrumGroup(min(g.center[0] for g, _, _ in chord), direction, base, n_dots,
                                tuple((shape, row) for _, shape, row in ordered),
                                tuple(beam_ends), tuple(g.center for g, _, _ in ordered)))
    for glyph in note_zone:
        if glyph.char not in RESTS:
            continue
        x, y = glyph.center
        direction = -1 if y < top + 2.25 * spacing else 1
        n_dots = sum(0 < dot.center[0] - glyph.right < .78 * spacing
                     and abs(dot.center[1] - y) < .62 * spacing for dot in dots)
        groups.append(DrumGroup(x, direction, RESTS[glyph.char], n_dots, (), points=((x, y),)))
    expected = Fraction(stack.get("expected") or "0") * 4
    voices = []
    for direction in (-1, 1):
        voice = sorted((g for g in groups if g.direction == direction), key=lambda g: g.x)
        if voice:
            if sum(map(_duration, voice)) != expected or any(g.dots > 2 for g in voice):
                return None
            voices.append(voice)
    # Simultaneous attacks across the two written voices must agree by x. A
    # close horizontal neighbor at a different time exposes a bad beam/flag.
    if len(voices) == 2:
        timed = [list(_timed(voice)) for voice in voices]
        for (a, first) in timed[0]:
            for (b, second) in timed[1]:
                if first.notes and second.notes and ((a == b) != (abs(first.x - second.x) < .75 * spacing)):
                    return None
    return voices


def _duration(group):
    return group.length * (2 - Fraction(1, 2 ** group.dots))


def _timed(groups):
    at = Fraction(0)
    for group in groups:
        yield at, group
        at += _duration(group)


def has_legacy_layout(signature):
    # Both uncommon position/shape pairs identify the legacy layout. A
    # single mark, or the top-line hat alone, cannot establish the drum map.
    return signature["x", 1] >= 2 and signature["diamond", 2] >= 2


def _tag(parent, name, content):
    ET.SubElement(parent, name).text = str(content)


def _display_pitch(row):
    step = 5 * 7 + 3 - row  # the top line is F5 in MusicXML's unpitched display coordinates
    return "CDEFGAB"[step % 7], step // 7


def _write_bar(measure, voices, divisions, instrument_ids, reference):
    required = {LEGACY_KEYS[head] for voice in voices for group in voice for head in group.notes}
    if not required <= instrument_ids.keys() or any(
        (_duration(group) * divisions).denominator != 1 for voice in voices for group in voice
    ):
        return False
    # Keep existing layout, meter, and directions. Move interleaved directions
    # ahead of the rebuilt voices with their original written-time offset.
    rhythmic = {"note", "forward", "backup"}
    tail, directions = [], []
    cursor = 0
    inside = False
    for child in list(measure):
        if child.tag in rhythmic:
            inside = True
            if child.find("chord") is None:
                cursor += int(child.findtext("duration", "0")) * (-1 if child.tag == "backup" else 1)
        elif child.tag == "barline" and child.get("location", "right") == "right":
            tail.append(child)
        elif inside and child.tag == "direction":
            directions.append((child, cursor + int(child.findtext("offset", "0"))))
        elif inside:
            return False
    for child in list(measure):
        if child.tag in rhythmic or child in tail:
            measure.remove(child)
    for child, offset in directions:
        node = child.find("offset")
        if node is None:
            node = ET.Element("offset")
            child.insert(len(child.findall("direction-type")), node)
        node.text = str(offset)
    for voice_no, voice in enumerate(voices, 1):
        if voice_no > 1:
            _tag(ET.SubElement(measure, "backup"), "duration", int(divisions * sum(map(_duration, voices[voice_no - 2]))))
        for index, (at, group) in enumerate(_timed(voice)):
            before = {key for key, _ in voice[index - 1].beams} if index else set()
            after = {key for key, _ in voice[index + 1].beams} if index + 1 < len(voice) else set()
            for chord_index, (head, row) in enumerate(group.notes or ((None, 0),)):
                note = ET.SubElement(measure, "note")
                if head:
                    key = LEGACY_KEYS[head, row]
                    note.set("id", f"{reference}-V{voice_no}-B{int(at * 32)}-K{key}")
                    if chord_index:
                        ET.SubElement(note, "chord")
                    display = ET.SubElement(note, "unpitched")
                    step, octave = _display_pitch(row)
                    _tag(display, "display-step", step)
                    _tag(display, "display-octave", octave)
                else:
                    ET.SubElement(note, "rest")
                _tag(note, "duration", int(divisions * _duration(group)))
                if head:
                    ET.SubElement(note, "instrument", id=instrument_ids[key])
                _tag(note, "voice", voice_no)
                _tag(note, "type", TYPE[group.length])
                for _ in range(group.dots):
                    ET.SubElement(note, "dot")
                if head:
                    _tag(note, "stem", "up" if group.direction < 0 else "down")
                    if head != "normal":
                        _tag(note, "notehead", head)
                if not chord_index:
                    for level, (beam, hook) in enumerate(group.beams, 1):
                        state = "continue" if beam in before and beam in after else (
                            "end" if beam in before else "begin" if beam in after else hook
                        )
                        ET.SubElement(note, "beam", number=str(level)).text = state
    measure.extend(tail)
    return True


def repair_printed_drums(xml, systems):
    """Replace complete, independently decoded drum bars on the recognized clock."""
    root = ET.fromstring(xml)
    definition = next((p for p in root.findall("part-list/score-part") if p.findtext("part-name") == "Drumset"), None)
    if definition is None:
        return xml, None
    part = next((p for p in root.findall("part") if p.get("id") == definition.get("id")), None)
    if part is None:
        return xml, None
    instrument_ids = {int(item.findtext("midi-unpitched")) - 1: item.get("id") for item in
                      definition.findall("midi-instrument") if item.findtext("midi-unpitched")}
    measures = part.findall("measure")
    starts = [0] + [i for i, measure in enumerate(measures) if i and measure.find("print") is not None
                    and any(measure.find("print").get(k) == "yes" for k in ("new-page", "new-system"))]
    if len(starts) != len(systems):
        return xml, None
    count, replaced = Counter(), []
    divisions = 1
    for start, end, (page, system, bars) in zip(starts, starts[1:] + [len(measures)], systems):
        for offset, measure in enumerate(measures[start:end]):
            divisions = int(measure.findtext("attributes/divisions", str(divisions)))
            if len(bars) != end - start or bars[offset] is None or divisions <= 0:
                continue
            voices = bars[offset]
            number = measure.get("number", str(start + offset + 1))
            ref = f"pdf-drum-P{page}-S{system}-M{start + offset + 1}"
            if _write_bar(measure, voices, divisions, instrument_ids, ref):
                replaced.append(number)
                count.update(LEGACY_KEYS[head] for voice in voices for group in voice for head in group.notes)
    if not replaced:
        return xml, None
    return ET.tostring(root, encoding="unicode"), {
        "layout": "MuseScore 3 standard kit",
        "replacedMeasures": replaced,
        "hitsByMidi": dict(sorted(count.items())),
    }
