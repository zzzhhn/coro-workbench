"""Join per-system OMR results into one page.

homr decides staff grouping per page. On a conductor's score whose systems
carry different instrumentations (page 1 of "Out of Time": 2 staves, then 5,
then 7) it falls back to one part with 315 measures for the whole piece.
Recognizing each system separately keeps the grouping right; this module
merges those runs by printed instrument name, filling the systems where an
instrument rests, and moves note positions from crop space to page space.
"""
from __future__ import annotations

import re
from copy import deepcopy
from fractions import Fraction
from xml.etree import ElementTree as ET

from .omr_text import parse_keep_comments

# Printed abbreviations of one instrument. Musescore prints a short name on
# later systems; both spellings must land in the same part.
ALIASES = {
    'fl': 'Flute', 'flute': 'Flute',
    'vo': 'Voice', 'voice': 'Voice',
    'sh': 'Synth', 'syn': 'Synth', 'snth': 'Synth', 'synth': 'Synth',
    'els': 'Electric Piano', 'ep': 'Electric Piano', 'elp': 'Electric Piano',
    'elguit': 'Electric Guitar', 'guit': 'Electric Guitar',
    'elb': 'Electric Bass', 'eb': 'Electric Bass', 'bass': 'Electric Bass',
    'dset': 'Drumset', 'drums': 'Drumset', 'drumset': 'Drumset',
    'vn': 'Violin', 'violin': 'Violin', 'vla': 'Viola', 'viola': 'Viola',
    'vc': 'Cello', 'cello': 'Cello',
}
POSITION = re.compile(r'imgpos:\s*(-?[\d.]+),\s*(-?[\d.]+)')


def display_name(key: str) -> str:
    """`Synth#1` -> `Synth 2`: the second instrument printed under one label."""
    base, _, ordinal = key.partition('#')
    return f'{base} {int(ordinal) + 1}' if ordinal.isdigit() and int(ordinal) else base


def normalize_name(name: str) -> str:
    key = re.sub(r'[^A-Za-z]', '', name or '').casefold()
    if key in ALIASES:
        return ALIASES[key]
    if key.startswith(('el', 'electric')):
        return (name or '').strip()
    return (name or '').strip()


def _named(root: ET.Element) -> list[tuple[str, ET.Element, list[ET.Element]]]:
    """(printed name, score-part, measures) for each part of one system run."""
    headers = {node.get('id'): node for node in root.findall('part-list/score-part')}
    out = []
    for part in root.findall('part'):
        header = headers.get(part.get('id'))
        name = header.findtext('part-name') if header is not None else ''
        out.append((normalize_name(name or ''), part, part.findall('measure')))
    return out


def _fold_grand_staves(named):
    """Two adjacent single-staff parts with one printed name are one instrument.

    A piano is printed as one bracketed pair of staves; homr may return it as
    two parts. The editor, the arranger and the singer all expect one part with
    two staves, so fold the second into the first and number its notes staff 2.
    """
    out, index = [], 0
    while index < len(named):
        name, part, measures = named[index]
        if index + 1 < len(named) and name and named[index + 1][0] == name:
            other_name, other, other_measures = named[index + 1]
            # homr usually returns a grand staff as one part carrying staff 1
            # and 2 notes; fold only when the two staves really are two parts.
            single = all(int(note.findtext("staff") or 1) == 1
                         for measure in measures for note in measure.iter("note"))
            other_single = all(int(note.findtext("staff") or 1) == 1
                               for measure in other_measures for note in measure.iter("note"))
            has_two = any(len({int(note.findtext("staff") or 1) for note in measure.iter("note")}) > 1
                          for measure in measures)
            # A part that already carries staff 1 and 2 is a grand staff done
            # right; folding two such parts would duplicate and scramble bars.
            if not has_two and single and other_single:
                folded = deepcopy(part)
                folded_measures = folded.findall("measure")
                for measure, extra in zip(folded_measures, other_measures):
                    for note in extra.iter("note"):
                        tag = note.find("staff")
                        if tag is None:
                            tag = ET.SubElement(note, "staff")
                        tag.text = "2"
                    for child in list(extra):
                        if child.tag == "attributes":
                            for element in list(child):
                                if element.tag in ("staff-details", "divisions", "time", "key", "clef"):
                                    continue
                                child.remove(element)
                        measure.append(deepcopy(child))
                for measure in folded_measures:
                    attributes = measure.find("attributes")
                    if attributes is None:
                        attributes = ET.Element("attributes")
                        measure.insert(0, attributes)
                    staves = attributes.find("staves")
                    if staves is None:
                        staves = ET.SubElement(attributes, "staves")
                    staves.text = "2"
                    if attributes.find("clef[@number='2']") is None:
                        clef = ET.SubElement(attributes, "clef", number="2")
                        ET.SubElement(clef, "sign").text = "F"
                        ET.SubElement(clef, "line").text = "4"
                out.append((name, folded, folded_measures))
                index += 2
                continue
        out.append((name, part, measures))
        index += 1
    return out


def _meter_of(measures, fallback=(4, 4)):
    for measure in measures:
        beats = measure.findtext('attributes/time/beats')
        unit = measure.findtext('attributes/time/beat-type')
        if beats and unit:
            return int(beats), int(unit)
    return fallback


def _rest_measure(number: int, meter, divisions: int) -> ET.Element:
    measure = ET.Element('measure', number=str(number))
    attributes = ET.SubElement(measure, 'attributes')
    ET.SubElement(attributes, 'divisions').text = str(divisions)
    time = ET.SubElement(attributes, 'time')
    ET.SubElement(time, 'beats').text = str(meter[0])
    ET.SubElement(time, 'beat-type').text = str(meter[1])
    note = ET.SubElement(measure, 'note')
    ET.SubElement(note, 'rest')
    ET.SubElement(note, 'duration').text = str(Fraction(meter[0] * divisions * 4, meter[1]))
    ET.SubElement(note, 'voice').text = '1'
    return measure


def merge_systems(runs, meters, page: int, page_offsets, divisions: int = 4, names=None, order=None) -> str:
    flat = []
    for item in (order or []):
        for key in (item if isinstance(item, (list, tuple)) else [item]):
            if key and key not in flat:
                flat.append(key)
    order_arg = flat
    """Merge system runs into one score-partwise string.

    `runs` is [(musicxml, measure_number_offset)]; `meters` maps a run index to
    its (beats, beat-type); `page_offsets` maps a run index to its (dx, dy) in
    page points, so `imgpos` comments stay usable by the review layer.

    `names` optionally gives, per run, the printed instrument for each part in
    document order. homr labels parts generically ("Voice", "Piano"), which
    cannot identify an instrument; the printed label, one per staff, can.
    """
    if names:
        # A brace pair's name is printed only on the system where the
        # instrument enters; later systems leave it blank. Every blank takes the
        # name at the same position in the nearest labelled system of equal size.
        for index, line in enumerate(names):
            if not line or all(line):
                continue
            same = [(abs(other - index), names[other]) for other in range(len(names))
                    if len(names[other]) == len(line) and all(names[other])]
            if not same:
                continue
            template = min(same, key=lambda pair: pair[0])[1]
            for position in range(len(line)):
                if not line[position]:
                    line[position] = template[position]
    headers: dict[str, ET.Element] = {}
    order: list[str] = []
    bodies: dict[str, list[ET.Element]] = {}
    past_meters = []
    number = 0
    for index, (xml, _offset) in enumerate(runs):
        root = parse_keep_comments(xml)
        dx, dy = page_offsets[index]
        named = _named(root)
        printed = (names or [None] * len(runs))[index] if index < len(names or []) else None
        # `printed` is a per-part merge key (instrument + staff slot); the part
        # headers keep the human instrument name.
        if printed:
            named = [((printed[position] if position < len(printed) and printed[position] else name), part, measures)
                     for position, (name, part, measures) in enumerate(named)]
        meter = meters.get(index, (4, 4))
        system_measures = max((len(measures) for _, _, measures in named), default=0)
        present = {}
        named = _fold_grand_staves(named)
        for name, part, measures in named:
            if not name:
                name = 'Part'
            if name not in headers:
                headers[name] = ET.Element('score-part', id='P%d' % (len(order) + 1))
                ET.SubElement(headers[name], 'part-name').text = display_name(name)
                ET.SubElement(headers[name], 'part-instrument')
                order.append(name)
                # A hidden staff's rests precede its first printed system.
                bodies[name] = [_rest_measure(i, m, divisions) for i, m in enumerate(past_meters, 1)]
            present[name] = measures
        # Every part known so far occupies these bars, resting when absent.
        for name in order:
            measures = present.get(name)
            if measures is None:
                bodies[name].extend(_rest_measure(number + offset + 1, meter, divisions)
                                    for offset in range(system_measures))
                continue
            kept = deepcopy(measures[:system_measures])
            for measure in kept:
                for note in measure.iter('note'):
                    # homr writes positions as comments inside <note>.
                    for child in list(note):
                        if not isinstance(child.tag, str):
                            match = POSITION.search(child.text or '')
                            if not match:
                                continue
                            x = float(match.group(1)) + dx
                            y = float(match.group(2)) + dy
                            child.text = POSITION.sub(f'imgpos: {x:g}, {y:g}', child.text, count=1)
            for offset in range(len(kept), system_measures):
                kept.append(_rest_measure(number + offset + 1, meter, divisions))
            for measure_index, measure in enumerate(kept):
                measure.set('number', str(number + measure_index + 1))
            bodies[name].extend(kept)
        number += system_measures
        past_meters.extend([meter] * system_measures)
    # A page that is missing an instrument still needs its bars, or the page
    # join pairs different parts and everything after shifts.
    for name in (order_arg or []):
        if name and name not in headers:
            headers[name] = ET.Element('score-part', id='P%d' % (len(order) + 1))
            ET.SubElement(headers[name], 'part-name').text = display_name(name)
            ET.SubElement(headers[name], 'part-instrument')
            order.append(name)
            bodies[name] = [_rest_measure(i, m, divisions) for i, m in enumerate(past_meters, 1)]
    final = list(order_arg or []) + [name for name in order if name not in (order_arg or [])]
    root = ET.Element('score-partwise', version='4.0')
    part_list = ET.SubElement(root, 'part-list')
    for name in final:
        part_list.append(headers[name])
    for name in final:
        part = ET.SubElement(root, 'part', id=headers[name].get('id'))
        part.extend(bodies[name])
    return ET.tostring(root, encoding='unicode')


def concatenate_by_name(page_paths, destination) -> None:
    """Join per-page scores part by part, keyed by printed part name.

    homr's joiner pairs parts by id. When each page comes from its own merge,
    ids are assigned per page (page 1 may write P1=Piano, page 2 P1=Flute), so
    joining by id would move one instrument's bars into another's staff.
    """
    roots = [ET.fromstring(path.read_text(encoding='utf-8')) for path in page_paths]
    order, parts, printed_kit_headers = [], {}, {}
    offset = 0
    for root in roots:
        headers = {node.get('id'): node.findtext('part-name') for node in root.findall('part-list/score-part')}
        for header in root.findall('part-list/score-part'):
            if header.findtext('part-name') == 'Drumset' and header.find('midi-instrument/midi-unpitched') is not None:
                # The complete printed-kit pass uses the same per-key IDs on
                # every page; later notes must keep their instrument definitions.
                printed_kit_headers['Drumset'] = [deepcopy(n) for n in header if n.tag in ('score-instrument', 'midi-instrument')
                                                  and (n.get('id') or '').startswith('pdf-kit-D')]
        page_bars = max((len(part.findall('measure')) for part in root.findall('part')), default=0)
        for part in root.findall('part'):
            name = headers.get(part.get('id'), '')
            if name not in parts:
                order.append(name)
                parts[name] = []
            measures = deepcopy(part.findall('measure'))
            # Measure numbers restart on every page; number them continuously or
            # a reader (and the editor's jump-to-bar) sees bar 1 eighteen times.
            for number, measure in enumerate(measures, offset + 1):
                measure.set('number', str(number))
            parts[name].extend(measures)
        offset += page_bars
    score = ET.Element('score-partwise', version='4.0')
    part_list = ET.SubElement(score, 'part-list')
    for index, name in enumerate(order):
        entry = ET.SubElement(part_list, 'score-part', id='P%d' % (index + 1))
        ET.SubElement(entry, 'part-name').text = display_name(name)
        entry.extend(printed_kit_headers.get(name, []))
    for index, name in enumerate(order):
        part = ET.SubElement(score, 'part', id='P%d' % (index + 1))
        part.extend(parts[name])
    destination.write_text(ET.tostring(score, encoding='unicode'), encoding='utf-8')


KEYBOARD = {'Piano', 'Electric Piano', 'Harpsichord', 'Organ', 'Keyboard'}


def demote_single_staff_instruments(xml: str, names: list[str]) -> tuple[str, list[str]]:
    """A non-keyboard instrument never carries two staves.

    homr sometimes marks a monophonic staff as staff 2 of a grand staff; the
    editor then prints an empty left-hand staff under a flute. When the printed
    name is not a keyboard, fold every note onto staff 1 and drop the second
    clef.
    """
    root = ET.fromstring(xml)
    headers = {node.get('id'): node.findtext('part-name') for node in root.findall('part-list/score-part')}
    changed = []
    for index, part in enumerate(root.findall('part')):
        name = headers.get(part.get('id'), '')
        tags = {note.findtext('staff') for note in part.iter('note')} - {None}
        if name in KEYBOARD or len(tags) < 2:
            continue
        for note in part.iter('note'):
            tag = note.find('staff')
            if tag is not None:
                tag.text = '1'
        for attributes in part.iter('attributes'):
            for clef in list(attributes.findall('clef')):
                if clef.get('number') not in (None, '1'):
                    attributes.remove(clef)
            staves = attributes.find('staves')
            if staves is not None:
                attributes.remove(staves)
        changed.append(name)
    return ET.tostring(root, encoding='unicode'), changed


IMGPOS_Y = re.compile(r'imgpos:\s*-?[\d.]+,\s*(-?[\d.]+)')


def _timeline(part: ET.Element) -> tuple[list[dict], set[int]]:
    """Every note group, direction and attribute of one part, timed in quarters.

    Times are absolute within the measure, so a staff can be lifted out of a
    two-staff part (or two single-staff parts joined) without replaying the
    backup/forward arithmetic of the source.
    """
    divisions, seen, measures = 1, set(), []
    for measure in part.findall('measure'):
        cursor = Fraction(0)
        entry = {'number': measure.get('number'), 'time': None, 'keys': {}, 'clefs': {},
                 'notes': [], 'directions': [], 'barlines': []}
        group = None
        for element in measure:
            if not isinstance(element.tag, str):
                continue
            if element.tag == 'attributes':
                value = element.findtext('divisions')
                if value:
                    divisions = int(value)
                    seen.add(divisions)
                if element.find('time') is not None:
                    entry['time'] = element.find('time')
                for key in element.findall('key'):
                    entry['keys'][key.get('number')] = key
                for clef in element.findall('clef'):
                    entry['clefs'][clef.get('number', '1')] = clef
            elif element.tag == 'note':
                length = Fraction(int(element.findtext('duration') or 0), divisions)
                if element.find('chord') is not None and group is not None:
                    group['elements'].append(element)
                    continue
                if element.find('chord') is not None:
                    element = deepcopy(element)
                    element.remove(element.find('chord'))
                group = {'staff': element.findtext('staff') or '1', 'voice': element.findtext('voice') or '1',
                         'at': cursor, 'length': length, 'elements': [element]}
                entry['notes'].append(group)
                cursor += length
            elif element.tag in ('backup', 'forward'):
                step = Fraction(int(element.findtext('duration') or 0), divisions)
                cursor += -step if element.tag == 'backup' else step
                group = None
            elif element.tag == 'direction':
                entry['directions'].append((element.findtext('staff') or '1', cursor, element))
            elif element.tag == 'barline':
                entry['barlines'].append(element)
        seen.add(divisions)
        measures.append(entry)
    return measures, seen


def _streams(root: ET.Element) -> list[tuple[int, str]]:
    """(part index, staff number) for every physical staff, top to bottom."""
    out = []
    for index, part in enumerate(root.findall('part')):
        count = max([int(text) for text in (node.text for node in part.iter('staves')) if text and text.isdigit()] or [1])
        out.extend((index, str(number)) for number in range(1, count + 1))
    return out


def _stream_y(part: ET.Element, staff: str) -> float | None:
    ys = []
    for note in part.iter('note'):
        if (note.findtext('staff') or '1') != staff:
            continue
        for child in note:
            if not isinstance(child.tag, str):
                match = IMGPOS_Y.search(child.text or '')
                if match:
                    ys.append(float(match.group(1)))
    ys.sort()
    return ys[len(ys) // 2] if ys else None


def _set(element: ET.Element, tag: str, text: str, before: tuple[str, ...] = ()) -> None:
    node = element.find(tag)
    if node is None:
        node = ET.Element(tag)
        position = next((index for index, child in enumerate(element)
                         if isinstance(child.tag, str) and child.tag in before), len(element))
        element.insert(position, node)
    node.text = text


NOTE_AFTER_VOICE = ('type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead',
                    'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen')
NOTE_AFTER_STAFF = ('beam', 'notations', 'lyric', 'play', 'listen')


def _build_part(part_id: str, sources: list[tuple[list[dict], str]], divisions: int) -> ET.Element:
    """One printed instrument from one or two lifted staves."""
    out = ET.Element('part', id=part_id)
    two = len(sources) == 2
    count = max(len(timeline) for timeline, _ in sources)

    def ticks(value: Fraction) -> str:
        return str(int(value * divisions))

    for index in range(count):
        entries = [(timeline[index] if index < len(timeline) else None, staff) for timeline, staff in sources]
        first = next((entry for entry, _ in entries if entry), None)
        measure = ET.SubElement(out, 'measure', number=(first or {}).get('number') or str(index + 1))
        attributes = ET.Element('attributes')
        if index == 0:
            ET.SubElement(attributes, 'divisions').text = str(divisions)
        keys = []
        for target, (entry, staff) in enumerate(entries, 1):
            if entry:
                key = entry['keys'].get(staff, entry['keys'].get(None))
                if key is not None:
                    keys.append((target, key))
        if keys:
            fifths = {key.findtext('fifths') for _, key in keys}
            if len(fifths) == 1:
                node = deepcopy(keys[0][1])
                node.attrib.pop('number', None)
                attributes.append(node)
            else:
                for target, key in keys:
                    node = deepcopy(key)
                    node.set('number', str(target))
                    attributes.append(node)
        time = next((entry['time'] for entry, _ in entries if entry and entry['time'] is not None), None)
        if time is not None:
            attributes.append(deepcopy(time))
        if index == 0 and two:
            ET.SubElement(attributes, 'staves').text = '2'
        for target, (entry, staff) in enumerate(entries, 1):
            clef = entry['clefs'].get(staff) if entry else None
            if clef is not None:
                node = deepcopy(clef)
                node.set('number', str(target))
                attributes.append(node)
        if len(attributes):
            measure.append(attributes)
        for target, (entry, staff) in enumerate(entries, 1):
            if not entry:
                continue
            for source_staff, at, direction in entry['directions']:
                if source_staff != staff:
                    continue
                node = deepcopy(direction)
                _set(node, 'staff', str(target), before=('sound', 'listening'))
                if at > 0:
                    ET.SubElement(ET.SubElement(measure, 'forward'), 'duration').text = ticks(at)
                measure.append(node)
                if at > 0:
                    ET.SubElement(ET.SubElement(measure, 'backup'), 'duration').text = ticks(at)
            groups = [group for group in entry['notes'] if group['staff'] == staff]
            voices = list(dict.fromkeys(group['voice'] for group in groups))
            for slot, voice in enumerate(voices):
                voice_id = str(slot + 1 + (4 if target == 2 else 0))
                cursor = Fraction(0)
                for group in sorted((g for g in groups if g['voice'] == voice), key=lambda g: g['at']):
                    if group['at'] > cursor:
                        ET.SubElement(ET.SubElement(measure, 'forward'), 'duration').text = ticks(group['at'] - cursor)
                    elif group['at'] < cursor:
                        ET.SubElement(ET.SubElement(measure, 'backup'), 'duration').text = ticks(cursor - group['at'])
                    for element in group['elements']:
                        node = deepcopy(element)
                        duration = node.find('duration')
                        if duration is not None:
                            duration.text = ticks(group['length'])
                        _set(node, 'voice', voice_id, before=NOTE_AFTER_VOICE)
                        _set(node, 'staff', str(target), before=NOTE_AFTER_STAFF)
                        measure.append(node)
                    cursor = group['at'] + group['length']
                if cursor > 0:
                    ET.SubElement(ET.SubElement(measure, 'backup'), 'duration').text = ticks(cursor)
        if first:
            for barline in first['barlines']:
                measure.append(deepcopy(barline))
    return out


def regroup_staves(xml: str, spans: list[list[int]], centres: list[float]) -> tuple[str, bool]:
    """Regroup a system's recognized staves into the printed instruments.

    homr decides which staves form a grand staff on its own. On "Out of Time"
    it pairs two synths, or a synth with the piano's right hand, while the
    printed braces pair the piano's two staves. Assigning printed names to
    parts by position then shifts every instrument below by one. Lift each
    physical staff out of homr's parts and rebuild one part per printed
    instrument (`spans`, staff indices of the system). `centres` are printed
    staff centres in the crop's pixel space; every lifted staff must sit
    nearest its printed staff, or the result is left unchanged.
    """
    root = parse_keep_comments(xml)
    parts = root.findall('part')
    streams = _streams(root)
    shape = [max([int(t) for t in (n.text for n in part.iter('staves')) if t and t.isdigit()] or [1]) for part in parts]
    if shape == [len(span) for span in spans]:
        return xml, False
    if len(streams) != len(centres) or sorted(i for span in spans for i in span) != list(range(len(centres))):
        return xml, False
    for position, (part_index, staff) in enumerate(streams):
        y = _stream_y(parts[part_index], staff)
        # A chord hanging on ledger lines pulls the median away from its own
        # staff centre, so require only that it lies between the neighbours.
        low = centres[position - 1] if position else float('-inf')
        high = centres[position + 1] if position + 1 < len(centres) else float('inf')
        if y is not None and not low < y < high:
            return xml, False
    timelines, divisions = [], {1}
    for part in parts:
        timeline, seen = _timeline(part)
        timelines.append(timeline)
        divisions |= seen
    target = 1
    for value in divisions:
        target = target * value // __import__('math').gcd(target, value)
    score = ET.Element(root.tag, root.attrib)
    for child in root:
        if isinstance(child.tag, str) and child.tag not in ('part-list', 'part'):
            score.append(deepcopy(child))
    part_list = ET.SubElement(score, 'part-list')
    for number, span in enumerate(spans, 1):
        header = ET.SubElement(part_list, 'score-part', id=f'P{number}')
        ET.SubElement(header, 'part-name').text = 'Piano' if len(span) == 2 else 'Voice'
    for number, span in enumerate(spans, 1):
        sources = [(timelines[streams[i][0]], streams[i][1]) for i in span]
        score.append(_build_part(f'P{number}', sources, target))
    return ET.tostring(score, encoding='unicode'), True
