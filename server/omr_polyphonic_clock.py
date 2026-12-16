"""Reclock an overfull, two-voice staff only when the printed bar accounts for every symbol."""
from collections import Counter, defaultdict
from dataclasses import dataclass
from fractions import Fraction
from itertools import product
from xml.etree import ElementTree as ET

from .omr_homr_kit import _edges
from .omr_instruments import measure_events
from .omr_text import note_position, parse_keep_comments
from .omr_ties import _meter
from .omr_vector import (CLEFS, DOT, RESTS, STEP_GLYPHS, _beam_y, _dot_count, _duration, _staff_key, _stem_attached,
                         instrument_name, instrument_rows, pitch_at, read_page, staff_boxes, system_bands, system_groups)


@dataclass
class Attack:
    x: float
    duration: Fraction
    notes: list
    dots: int = 0
    beams: tuple = ()


def _partition(lanes, rests, meter, space):
    if not all(lanes) or len(rests) > 6:
        return None
    solutions = []
    for assignments in product((0, 1), repeat=len(rests)):
        pair = [list(lane) for lane in lanes]
        for voice, pause in zip(assignments, rests):
            pair[voice].append(pause)
        if any(sum(a.duration for a in lane) != meter for lane in pair):
            continue
        clocks = []
        for lane in pair:
            t, clock = Fraction(), []
            for a in sorted(lane, key=lambda a: a.x):
                clock.append((t, a))
                t += a.duration
            clocks.append(clock)
        if any((t == u and abs(a.x-b.x) > 1.4*space) or (t < u and a.x >= b.x-.7*space)
               or (t > u and a.x <= b.x+.7*space) for t, a in clocks[0] for u, b in clocks[1]):
            continue
        solutions.append(clocks)
    return solutions[0] if len(solutions) == 1 else None


def _clock(glyphs, stems, beams, staff, edges, notes, clef, meter, scale):
    s = staff.space
    zone = [g for g in glyphs if edges[0] < g.x < edges[1] and staff.top-5.5*s <= g.y <= staff.bottom+3*s]
    symbols = [g for g in zone if 0xe0a0 <= g.char <= 0xe0f9 or 0xe4e1 <= g.char <= 0xe4f6]
    if len(symbols) != len(notes) or not symbols or len(symbols) > 96:
        return None
    if any(0xe880 <= g.char <= 0xe88a or 0xe220 <= g.char <= 0xe22f or 0xe500 <= g.char <= 0xe505
           for g in zone):  # printed tuplet numbers or tremolo strokes need another clock
        return None
    if any(g.char not in {0xe0a3, 0xe0a4} and g.char not in RESTS for g in symbols):
        return None
    matched = {}
    for n in notes:
        if (pos := note_position(n)) is None:
            return None
        x, y = pos[0]*scale[0], pos[1]*scale[1]
        pitch = (n.findtext('pitch/step'), int(n.findtext('pitch/octave', '-12')))
        choices = sorted(((abs(g.x-x)/s, g) for g in symbols if abs(g.x-x) <= 3.2*s and abs(g.y-y) <= 2.8*s and
                          ((g.char in RESTS and n.find('rest') is not None) or
                           (g.char in STEP_GLYPHS and pitch_at(staff, g.y, clef) == pitch))), key=lambda pair: pair[0])
        if not choices or (len(choices)>1 and choices[1][0]-choices[0][0] < .42) or choices[0][1] in matched:
            return None
        matched[choices[0][1]] = n
    groups, rests = defaultdict(list), []
    for g, n in matched.items():
        if g.char in RESTS:
            dots = sum(dot.char == DOT and 0 < dot.left-g.right < .9*s and abs(dot.y-g.y) < .8*s for dot in zone)
            if dots > 1:
                return None
            rests.append(Attack(g.x, RESTS[g.char]*(Fraction(3, 2) if dots else 1), [n], dots))
        else:
            stem = _stem_attached(g, stems, s)
            if stem is None:
                return None
            groups[stem].append(g)
    lanes = [[], []]
    for stem, heads in groups.items():
        up, down = min(g.y for g in heads)-stem.top, stem.bottom-max(g.y for g in heads)
        if abs(up-down) < 1.3*s:
            return None
        direction = 0 if up > down else 1
        spelling = {(_duration(g, zone, stems, beams, s), _dot_count(g, zone, stems, s)) for g in heads}
        if len(spelling) != 1:
            return None
        duration, dots = spelling.pop()
        layers = [(i, _beam_y(beam, stem.x)) for i, beam in enumerate(beams)
                  if min(v[0] for v in beam)-.5*s < stem.x < max(v[0] for v in beam)+.5*s
                  and stem.top-.9*s <= _beam_y(beam, stem.x) <= stem.bottom+.9*s]
        awarded = []
        for i, _ in sorted(layers, key=lambda pair: pair[1], reverse=bool(direction)):
            left, right = min(v[0] for v in beams[i]), max(v[0] for v in beams[i])
            awarded.append((i, 'forward hook' if right-stem.x >= stem.x-left else 'backward hook'))
        lanes[direction].append(Attack(min(g.x for g in heads), duration, [matched[g] for g in heads], dots, tuple(awarded)))
    return _partition(lanes, rests, meter, s)


def _write(measure, clocks, divisions, meter):
    voices = Counter()
    for idx, lane in enumerate(clocks):
        for _, attack in lane:
            if attack.notes[0].find('pitch') is not None:
                voices.update((idx, voice) for voice in {n.findtext('voice', '1') for n in attack.notes})
    labels = sorted({v for _, v in voices})
    if len(labels) != 2:
        return False
    straight = voices[0, labels[0]] + voices[1, labels[1]]
    crossed = voices[0, labels[1]] + voices[1, labels[0]]
    if straight == crossed:
        return False
    if straight < crossed:
        labels.reverse()
    types = {Fraction(4, 2**i): t for i, t in enumerate(('whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th'))}
    original_order = {n: i for i, n in enumerate(measure.findall('note'))}
    names = {}
    for idx, lane in enumerate(clocks):
        for _, a in lane:
            base = a.duration / (2 - Fraction(1, 2**a.dots))
            if base not in types or (a.duration*divisions).denominator != 1:
                return False
            for n in a.notes:
                if n.find('voice') is None or n.find('type') is None or n.find('duration') is None:
                    return False
                if n.findtext('voice') != labels[idx] and (n.find('tie') is not None or list(n.findall('notations/*'))):
                    return False
            names[id(a)] = types[base]
    for child in list(measure):
        if child.tag in ('note', 'forward', 'backup'):
            measure.remove(child)
    ending = measure.find("barline[@location='right']")
    if ending is not None:
        measure.remove(ending)
    for idx, lane in enumerate(clocks):
        if idx:
            ET.SubElement(ET.SubElement(measure, 'backup'), 'duration').text = str(int(meter*divisions))
        for i, (_, a) in enumerate(lane):
            prev = {k for k, _ in lane[i-1][1].beams} if i else set()
            following = {k for k, _ in lane[i+1][1].beams} if i+1 < len(lane) else set()
            for pos, n in enumerate(sorted(a.notes, key=original_order.get)):
                for tag in ('chord', 'beam', 'dot'):
                    for el in n.findall(tag):
                        n.remove(el)
                if pos:
                    n.insert(0, ET.Element('chord'))
                n.find('voice').text = labels[idx]
                n.find('duration').text = str(int(a.duration*divisions))
                n.find('type').text = names[id(a)]
                for dot in range(a.dots):
                    n.insert(list(n).index(n.find('type')) + dot + 1, ET.Element('dot'))
                if n.find('stem') is not None:
                    n.find('stem').text = ('up', 'down')[idx]
                if not pos:
                    at = next((j for j, el in enumerate(n) if el.tag in ('notations', 'lyric', 'play', 'listen')), len(n))
                    for depth, (key, hook) in enumerate(a.beams, 1):
                        el = ET.Element('beam', number=str(depth))
                        el.text = ('continue' if key in following else 'end') if key in prev else 'begin' if key in following else hook
                        n.insert(at+depth-1, el)
                measure.append(n)
    if ending is not None:
        measure.append(ending)
    return True


def apply_polyphonic_clock(xml, document, page_number, size):
    root = parse_keep_comments(xml)
    headers = {h.get('id'): h.findtext('part-name') for h in root.findall('part-list/score-part')}
    candidates = defaultdict(list)
    for part in root.findall('part'):
        div, meter = 1, None
        for ix, m in enumerate(part.findall('measure')):
            for attrs in m.findall('attributes'):
                meter = _meter(attrs, meter)
            events, _, div = measure_events(m, div)
            if not meter or max((at+d for at, d, _ in events), default=0) <= meter:
                continue
            ns = m.findall('note')
            if (m.get('implicit') == 'yes' or m.get('non-controlling') == 'yes' or div < 1
                    or len({n.findtext('voice') for n in ns}) != 2 or len({n.findtext('staff', '1') for n in ns}) != 1
                    or any(n.find(k) is not None for n in ns for k in ('grace', 'time-modification','notations/tuplet','unpitched'))
                    or any(el.tag not in ('attributes', 'print','note','backup','forward','barline') for el in m)
                    or any(el.tag in ('attributes','print') for el in list(m)[list(m).index(ns[0])+1:])
                    or len(m.findall('barline')) > 1 or any(el.get('location') != 'right' for el in m.findall('barline'))):
                continue
            candidates[ix].append((headers.get(part.get('id')), m, ns, div, meter))
    if not candidates:
        return xml, []
    glyphs, rows, stems, beams = read_page(document, page_number)
    staves = staff_boxes(rows)
    if not staves:
        return xml, []
    groups = system_groups(staves, system_bands(document, page_number, staves))
    edges = [_edges(stems, group[0]) for group in groups]
    if any(not row for row in edges) or any(len(p.findall('measure')) != sum(map(len, edges)) for p in root.findall('part')):
        return xml, []
    page = document[page_number-1]
    try:
        if page.get_rotation():
            return xml, []
        w, h = page.get_size()
    finally:
        page.close()
    receipt, offset = [], 0
    for row, xs in zip(instrument_rows(document, page_number, staves, groups), edges):
        names = [instrument_name(n) for n, _ in row]
        for local, right in enumerate(xs):
            for name, m, ns, div, meter in candidates.get(offset+local, []):
                if not name or names.count(name) != 1:
                    continue
                span = row[names.index(name)][1]
                if len(span) != 1:
                    continue
                staff = staves[span[0]]
                clef, _ = _staff_key(glyphs, staff)
                clefs = [g for g in glyphs if g.char in CLEFS and staff.left-4*staff.space <= g.left < right
                         and staff.top-2*staff.space < g.y < staff.bottom+2*staff.space]
                if clef == 'perc' or len(clefs) != 1:
                    continue
                left = xs[local-1] if local else staff.left
                clocks = _clock(glyphs, stems, beams, staff, (left, right), ns, clef, meter, (w/size[0], h/size[1]))
                if clocks and _write(m, clocks, div, meter):
                    receipt.append({'part': name, 'pageMeasure': offset+local+1, 'noteIds': [n.get('id') for n in ns]})
        offset += len(xs)
    return (ET.tostring(root, encoding='unicode'), receipt) if receipt else (xml, [])
