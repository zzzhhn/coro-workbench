"""Replace a pitched homr drum part only if its entire printed kit is readable."""
from collections import Counter
from fractions import Fraction
from xml.etree import ElementTree as ET

from .omr_drum_notation import LEGACY_KEYS, _write_bar, decode_drum_system, has_legacy_layout, read_vector_drums
from .omr_text import parse_keep_comments
from .omr_vector import _staff_key, instrument_name, printed_part_names, read_page, staff_boxes, system_bands, system_groups


def _edges(stems, staff):
    s = staff.space
    hits = sorted(v.x for v in stems if v.width > .14 * s and staff.left + 3*s < v.x <= staff.right + s
                  and v.top <= staff.top + .3*s and v.bottom >= staff.bottom - .3*s)
    edges = []
    for x in hits:
        if not edges or x - edges[-1] > 2*s:
            edges.append(x)
    return edges if edges and abs(edges[-1] - staff.right) <= 2*s else []


def _decode_page(document, page_no, measures, system_lengths):
    glyphs, rows, strokes, _ = read_page(document, page_no)
    staves = staff_boxes(rows)
    systems = system_groups(staves, system_bands(document, page_no, staves))
    if len(systems) != len(system_lengths) or sum(system_lengths) != len(measures):
        return None
    bars, signature = [], Counter()
    vector = None
    meter = None
    for group, count in zip(systems, system_lengths):
        kits = [s for s in group if _staff_key(glyphs, s)[0] == 'perc']
        names = printed_part_names(document, page_no, group)
        named = [s for s, name in zip(group, names) if instrument_name(name) == 'Drumset']
        if kits != named or len(kits) > 1 or count < 1:
            return None
        edges = _edges(strokes, kits[0] if kits else group[0])
        stacks = []
        if len(edges) != count:
            return None
        left = (kits or group)[0].left
        for idx, right in enumerate(edges):
            m = measures[len(bars) + idx]
            for time in m.findall('attributes/time'):
                beats, unit = time.findtext('beats', ''), time.findtext('beat-type', '')
                if not beats.isdigit() or not unit.isdigit() or not (int(beats) and int(unit)):
                    return None
                meter = Fraction(int(beats), int(unit))
            if meter is None:
                return None
            stacks.append(ET.Element('stack', left=str(left), right=str(right), expected=str(meter)))
            left = right
        if not kits:
            bars.extend([None] * count)
            continue
        staff = kits[0]
        if vector is None:
            vector = read_vector_drums(document, page_no, document[page_no - 1].get_size())
        lines = ET.Element('staff')
        row = ET.SubElement(lines, 'lines')
        for i in range(5):
            ET.SubElement(ET.SubElement(row, 'line'), 'point', y=str(staff.top + i * staff.space))
        decoded, seen = decode_drum_system(lines, stacks, vector)
        signature.update(seen)
        for bar, stack in zip(decoded, stacks):
            # None normally means either an empty bar or an unsupported one.
            # Only a printed whole-measure rest may pass as an empty kit bar.
            if bar is None:
                marks = [g.char for g in glyphs if float(stack.get('left')) < g.x < float(stack.get('right'))
                         and staff.top - 2.8*staff.space < g.y < staff.bottom + 1.4*staff.space]
                if any(0xe0a0 <= c <= 0xe0f9 for c in marks) or [c for c in marks if 0xe4e1 <= c <= 0xe4ec] != [0xe4e3]:
                    return None
            bars.append(bar)
    return bars, signature


def replace_homr_kit(document, pages):
    """Return all page copies and a receipt, or None; a partial GM kit would misplay the untouched bars."""
    staged, signature = [], Counter()
    for page_no, size, xml, system_lengths in pages:
        root = parse_keep_comments(xml)
        defs = [d for d in root.findall('part-list/score-part') if d.findtext('part-name') == 'Drumset']
        if len(defs) != 1 or defs[0].find('midi-instrument') is not None:
            return None
        part = root.find(f"part[@id='{defs[0].get('id')}']")
        if part is None or part.find('.//unpitched') is not None or any(
                part.find('.//note/' + tag) is not None for tag in ('lyric', 'grace', 'time-modification', 'ornaments',
                        'notations/ornaments', 'notations/articulations', 'notations/fermata', 'notations/technical')):
            return None
        result = _decode_page(document, page_no, part.findall('measure'), system_lengths)
        if result is None:
            return None
        bars, seen = result
        if not seen.keys() <= LEGACY_KEYS.keys():
            return None
        signature.update(seen)
        staged.append((page_no, size, root, defs[0], part, bars))
    if not has_legacy_layout(signature):
        return None
    ids = {k: f'pdf-kit-D{k}' for k in sorted({LEGACY_KEYS[k] for k in signature})}
    rewritten, replaced_bars = [], 0
    for page_no, size, root, definition, part, bars in staged:
        for k, instrument in ids.items():
            tag = ET.SubElement(definition, 'score-instrument', id=instrument)
            ET.SubElement(tag, 'instrument-name').text = f'GM percussion {k}'
        for k, instrument in ids.items():
            tag = ET.SubElement(definition, 'midi-instrument', id=instrument)
            ET.SubElement(tag, 'midi-channel').text = '10'
            ET.SubElement(tag, 'midi-unpitched').text = str(k + 1)
        w, h = document[page_no - 1].get_size()
        divisions = 1
        for i, (m, voices) in enumerate(zip(part.findall('measure'), bars)):
            for a in m.findall('attributes'):
                divisions = int(a.findtext('divisions', str(divisions)))
                if divisions < 1:
                    return None
                for item in list(a):
                    if item.tag in ('key', 'staves', 'clef'):
                        a.remove(item)
            if i == 0:
                attrs = m.find('attributes')
                if attrs is None:
                    attrs = ET.Element('attributes')
                    m.insert(0, attrs)
                clef = ET.SubElement(attrs, 'clef')
                ET.SubElement(clef, 'sign').text = 'percussion'
            if voices is None:
                if m.find('note/pitch') is not None or any(n.find('rest') is None for n in m.findall('note')):
                    return None
                continue
            ref = f'pdf-drum-P{page_no}-M{i + 1}'
            if not _write_bar(m, voices, divisions, ids, ref):
                return None
            ordered = [pt for voice in voices for g in voice for pt in g.points]
            notes = m.findall('note')
            if len(ordered) != len(notes):
                return None
            for j, (n, (x, y)) in enumerate(zip(notes, ordered)):
                if not n.get('id'):
                    n.set('id', f'{ref}-R{j}')
                n.append(ET.Comment(f' imgpos: {round(x*size[0]/w)}, {round(y*size[1]/h)} '))
            replaced_bars += 1
        rewritten.append(ET.tostring(root, encoding='unicode'))
    return rewritten, {'bars': replaced_bars, 'hits': sum(signature.values()), 'keys': sorted(ids)}
