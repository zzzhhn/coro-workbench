"""Match printed vector PDF part labels to Audiveris system geometry before export."""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from copy import deepcopy
from fractions import Fraction
from statistics import mean
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from .omr_drum_notation import decode_drum_system, has_legacy_layout, read_vector_drums, repair_printed_drums
from .omr_text_extract import pdf_boxes

# Zero-based GM programs. A generic synth label identifies a family only.
FAMILIES = [
    ("Flute", 73, ("flute", "fl")),
    ("Vocal", 53, ("vocal", "voice", "vo")),
    ("Crystal Synthesizer", 98, ("crystalsynthesizer",)),
    ("Synthesizer", 89, ("synth", "synthesizer")),
    ("Electric Piano", 4, ("electricpiano", "elpno", "epiano")),
    ("Piano", 0, ("piano", "pno", "pf")),
    ("Electric Guitar", 27, ("electricguitar", "elguit", "egtr")),
    ("Electric Bass", 33, ("electricbass", "elb", "ebass")),
    ("Drumset", 0, ("drumset", "drums", "dset")),
    ("Hand Clap", 0, ("handclap", "hdclp")),
    ("Violin", 40, ("violin", "vln")),
    ("Viola", 41, ("viola", "vla")),
    ("Cello", 42, ("cello", "violoncello", "vc")),
    ("Clarinet", 71, ("clarinet", "cl")),
    ("Trumpet", 56, ("trumpet", "tpt")),
]
BY_LABEL = {alias: (family, program) for family, program, aliases in FAMILIES for alias in aliases}


def printed_label(staves, boxes):
    lines = [[float(pt.get("y")) for pt in staff.findall("lines/line/point[1]")] for staff in staves]
    if not lines or any(len(row) < 2 for row in lines):
        return None
    spacing = (lines[0][-1] - lines[0][0]) / (len(lines[0]) - 1)
    if spacing <= 0:
        return None
    middle = (lines[0][0] + lines[-1][-1]) / 2
    left = float(staves[0].get("left"))
    words = sorted((b["box"][0], b["text"]) for b in boxes if re.search(r"[A-Za-z]", b["text"]) and b["box"][2] < left
                   and abs((b["box"][1] + b["box"][3]) / 2 - middle) < 1.4 * spacing)
    label = re.sub(r"[.\s]", "", "".join(word for _, word in words)).casefold()
    return BY_LABEL.get(label)


def system_labels(parts, boxes):
    staves = [part.findall("staff") for part in parts]
    labels = [printed_label(group, boxes) for group in staves]
    # Audiveris sometimes splits a bracketed grand staff across two parts. Only
    # pair unlabelled adjacent single staves with a keyboard name centered between them.
    for i in range(len(parts) - 1):
        if any(labels[i:i + 2]) or len(staves[i]) != 1 or len(staves[i + 1]) != 1:
            continue
        top, bottom = staves[i][0], staves[i + 1][0]
        if abs(int(top.get("left")) - int(bottom.get("left"))) > 4:
            continue
        label = printed_label([top, bottom], boxes)
        if label and label[0] in {"Piano", "Electric Piano"}:
            labels[i] = (label[0] + " (upper staff)", label[1])
            labels[i + 1] = (label[0] + " (lower staff)", label[1])
    return labels


def route_book(archive, pdf, first_page, destination):
    """Write a separate book with verified physical parts assigned to logical parts.

    Unmatched labels keep their existing slots. Concurrent identical labels use
    visible staff order within each system; this is a section, not a player identity.
    """
    import pypdfium2 as pdfium

    with ZipFile(archive) as src, pdfium.PdfDocument(str(pdf)) as document:
        book = ET.fromstring(src.read("book.xml"))
        scores = book.findall("score")
        if len(scores) != 1:
            return None
        score = scores[0]
        originals = {p.get("id"): p for p in score.findall("logical-part")}
        records, repeated, hats, drum_systems, drum_layout = [], set(), [], [], Counter()
        for index, stub in enumerate(book.findall("sheet")):
            number = int(stub.get("number", index + 1))
            sheet = ET.fromstring(src.read(f"sheet#{number}/sheet#{number}.xml"))
            picture = sheet.find("picture")
            size = (int(picture.get("width")), int(picture.get("height")))
            page = first_page + index
            boxes = pdf_boxes(str(pdf), page, size)
            crosses = drum_crosses(pdf, page, size)
            vector = None
            refs = stub.findall("page/system")
            systems = sheet.findall("page/system")
            if len(refs) != len(systems):
                return None
            for system, ref in zip(systems, refs):
                parts, assignments = system.findall("part"), ref.findall("part")
                if len(parts) != len(assignments):
                    return None
                found, hits = Counter(), []
                stacks = system.findall("stack")
                bars = [None] * len(stacks)
                for part, assignment, family in zip(parts, assignments, system_labels(parts, boxes)):
                    old = assignment.get("logical-id")
                    if old not in originals:
                        return None
                    found[family] += 1
                    records.append((assignment, old, family, len(part.findall("staff")), found[family]))
                    if family and family[0] == "Drumset" and len(part.findall("staff")) == 1:
                        hits.extend(hat_slots(part.find("staff"), stacks, crosses))
                        if vector is None:
                            vector = read_vector_drums(document, page, size)
                        bars, signature = decode_drum_system(part.find("staff"), stacks, vector)
                        drum_layout.update(signature)
                if sum(n for f, n in found.items() if f and f[0] == "Drumset") > 1:
                    bars = [None] * len(stacks)
                drum_systems.append((page, system.get("id"), bars))
                hats.append((len(stacks), hits))
                repeated.update(f for f, n in found.items() if n > 1)
        matches = sum(family is not None for _, _, family, _, _ in records)
        if not matches:
            return None
        groups = defaultdict(list)
        for assignment, old, family, staves, rank in records:
            slot = old if family is None else rank if family in repeated else None
            groups[(family, staves, slot)].append((assignment, old))
        if len(groups) > 32:
            return None
        # Preserve source order as closely as possible for optional or hidden staves.
        centers = {key: mean(int(old) for _, old in rows) for key, rows in groups.items()}
        for family in repeated - {None}:
            keys = [key for key in groups if key[0] == family]
            center = mean(int(old) for key in keys for _, old in groups[key])
            centers.update({key: center for key in keys})
        ordered = sorted(groups.items(), key=lambda item: (centers[item[0]], int(item[0][2] or 0)))
        for old in originals.values():
            score.remove(old)
        names = []
        for number, ((family, _, slot), rows) in enumerate(ordered, 1):
            template = deepcopy(originals[rows[0][1]])
            template.set("id", str(number))
            if family:
                name, program = family
                if slot:
                    name += f" ({slot})"
                template.set("name", name)
                template.set("abbreviation", name)
                template.set("midi-program", str(program + 1))
            score.insert(number - 1, template)
            names.append(template.get("name"))
            for assignment, _ in rows:
                assignment.set("logical-id", str(number))
        with ZipFile(destination, "w") as out:
            for entry in src.infolist():
                data = ET.tostring(book, encoding="utf-8", xml_declaration=True) if entry.filename == "book.xml" else src.read(entry)
                out.writestr(entry, data)
        return {"matched": matches, "physicalParts": len(records), "names": names, "hats": hats,
                "drumSystems": drum_systems if has_legacy_layout(drum_layout) else []}


def measure_events(measure, initial_divisions):
    """MusicXML cursor in quarter notes, including polyphonic backups and chord onsets."""
    cursor = previous = Fraction(0)
    divisions = initial_divisions
    events = []
    for item in measure:
        if item.tag == "attributes":
            divisions = int(item.findtext("divisions", str(divisions)))
        elif item.tag in ("forward", "backup", "note"):
            duration = Fraction(int(item.findtext("duration", "0")), divisions)
            chord = item.find("chord") is not None
            if item.tag == "note":
                events.append((previous if chord else cursor, duration, item))
            if not chord:
                previous = cursor
                cursor += -duration if item.tag == "backup" else duration
    return events, cursor, divisions


def same_written_events(original, routed):
    def signature(xml):
        notes = Counter()
        lengths = set()
        for part in ET.fromstring(xml).findall("part"):
            measures = part.findall("measure")
            lengths.add(len(measures))
            divisions = 1
            for index, measure in enumerate(measures):
                events, _, divisions = measure_events(measure, divisions)
                for at, duration, note in events:
                    pitch = note.find("pitch")
                    if pitch is None:
                        pitch = note.find("unpitched")
                    if pitch is not None:
                        notes[(index, at, duration, pitch.tag, tuple((p.tag, p.text) for p in pitch))] += 1
        return lengths, notes
    return signature(original) == signature(routed)


def drum_crosses(pdf, page_number, size):
    """SMuFL noteheadXBlack; use tight ink bounds rather than a font's full em box."""
    import pypdfium2 as pdfium
    with pdfium.PdfDocument(str(pdf)) as document:
        page = document[page_number - 1]
        width, height = page.get_size()
        text = page.get_textpage()
        crosses = []
        for index in range(text.count_chars()):
            if text.get_text_range(index, 1) == "\ue0a9":
                left, bottom, right, top = text.get_charbox(index)
                crosses.append(((left + right) * size[0] / (2 * width),
                                (height - (top + bottom) / 2) * size[1] / height))
        return crosses


def hat_slots(staff, stacks, crosses):
    lines = staff.findall("lines/line")
    if len(lines) != 5:
        return []
    # Avoid assigning an instrument to nonstandard or strongly sloping staves.
    ends = [float(p.get("y")) for p in lines[0].findall("point")]
    y = ends[0]
    spacing = (float(lines[-1].find("point").get("y")) - y) / 4
    if spacing <= 0 or max(ends) - min(ends) > spacing / 4:
        return []
    marks = [x for x, cy in crosses if abs(cy - (y - spacing / 2)) < spacing / 4]
    result = []
    for i, stack in enumerate(stacks):
        left, right = float(stack.get("left")), float(stack.get("right"))
        slots = [(left + float(s.get("x-offset")), Fraction(s.get("time-offset")) * 4)
                 for s in stack.findall("slot") if s.get("time-offset") and s.get("x-offset")]
        for x in marks:
            if left < x < right:
                times = {at for cx, at in slots if abs(cx - x) <= .8 * spacing}
                if len(times) == 1:
                    result.append((i, times.pop()))
    return result


def add_printed_hats(xml, systems):
    root = ET.fromstring(xml)
    definition = next((p for p in root.findall("part-list/score-part") if p.findtext("part-name") == "Drumset"), None)
    if definition is None:
        return xml, 0
    part = next(p for p in root.findall("part") if p.get("id") == definition.get("id"))
    instruments = {p.get("id"): int(p.findtext("midi-unpitched")) - 1
                   for p in definition.findall("midi-instrument") if p.findtext("midi-unpitched")}
    hat_id = next((key for key, pitch in instruments.items() if pitch == 42), None)
    if not hat_id:
        return xml, 0
    measures = part.findall("measure")
    starts = [0] + [i for i, m in enumerate(measures) if i and m.find("print") is not None
                    and any(m.find("print").get(k) == "yes" for k in ("new-page", "new-system"))]
    if len(starts) != len(systems):
        return xml, 0
    marks = defaultdict(set)
    for start, end, (count, hits) in zip(starts, starts[1:] + [len(measures)], systems):
        if end - start == count:
            for offset, at in hits:
                marks[start + offset].add(at)
    divisions = 1
    bar_length = Fraction(4)
    added = 0
    for i, measure in enumerate(measures):
        meter = measure.find("attributes/time")
        if meter is not None:
            beats, unit = meter.findtext("beats", ""), meter.findtext("beat-type", "")
            bar_length = (Fraction(4 * sum(map(int, beats.split("+"))), int(unit))
                          if re.fullmatch(r"[0-9]+(?:\+[0-9]+)*", beats) and unit.isdigit() and int(unit) else 0)
        events, cursor, divisions = measure_events(measure, divisions)
        present = {at for at, _, n in events if n.find("instrument") is not None
                   and instruments.get(n.find("instrument").get("id")) in (42, 44, 46, 49, 51, 52, 55, 57, 59)}
        times = sorted(at for at in marks[i] - present if 0 <= at < bar_length
                       and (at * divisions).denominator == 1)
        if not times or (cursor * divisions).denominator != 1:
            continue
        voice = max((int(n.findtext("voice", "1")) for _, _, n in events if n.findtext("voice", "1").isdigit()), default=1) + 1
        closing = [b for b in measure.findall("barline") if b.get("location", "right") == "right"]
        for barline in closing:
            measure.remove(barline)
        for at in times:
            shift = int((at - cursor) * divisions)
            if shift:
                move = ET.SubElement(measure, "forward" if shift > 0 else "backup")
                ET.SubElement(move, "duration").text = str(abs(shift))
            note = ET.SubElement(measure, "note")
            pos = ET.SubElement(note, "unpitched")
            ET.SubElement(pos, "display-step").text = "G"
            ET.SubElement(pos, "display-octave").text = "5"
            ET.SubElement(note, "duration").text = "1"
            ET.SubElement(note, "instrument", id=hat_id)
            ET.SubElement(note, "voice").text = str(voice)
            ET.SubElement(note, "notehead").text = "x"
            cursor = at + Fraction(1, divisions)
            added += 1
        measure.extend(closing)
    return (ET.tostring(root, encoding="unicode"), added) if added else (xml, 0)


def normalize_audiveris_kit(xml):
    """Audiveris 5.11 writes zero-based GM drum keys in a one-based XML field."""
    root = ET.fromstring(xml)
    if not any("Audiveris" in (e.text or "") for e in root.findall("identification/encoding/software")):
        return xml
    changed = False
    for part in root.findall("part-list/score-part"):
        by_id = {n.get("id"): n.findtext("instrument-name") for n in part.findall("score-instrument")}
        drums = [(by_id.get(n.get("id")), n.find("midi-unpitched")) for n in part.findall("midi-instrument")]
        anchors = {"Bass_Drum_1": 36, "Acoustic_Snare": 38, "Closed_Hi_Hat": 42, "Open_Hi_Hat": 46}
        offsets = [int(node.text) - anchors[name] for name, node in drums if name in anchors and node is not None]
        if len(offsets) >= 2 and set(offsets) == {0}:
            for _, node in drums:
                if node is not None and 0 <= int(node.text) < 128:
                    node.text = str(int(node.text) + 1)
            changed = True
    return ET.tostring(root, encoding="unicode") if changed else xml


def apply_printed_instrument_evidence(original_xml, routed_xml, evidence):
    """Check the export before changing any verified drum measures."""
    if not same_written_events(original_xml, routed_xml):
        return None
    xml = normalize_audiveris_kit(routed_xml)
    hats = evidence.pop("hats")
    drum_systems = evidence.pop("drumSystems")
    if drum_systems:
        xml, drums = repair_printed_drums(xml, drum_systems)
        if drums:
            evidence["printedDrums"] = drums
        evidence["confirmedHatOnsets"] = 0
    else:
        xml, evidence["confirmedHatOnsets"] = add_printed_hats(xml, hats)
    return xml, evidence
