"""Reconcile recognized rests with the printed rests and heads of a vector score.

homr sometimes reports a chord tone as a rest in a second voice (the head is
there, but the attention landed on the stem side), or reports a head it has
already read as a note a second time as a rest. Both leave a printed head with
a rest on it and no rest glyph nearby. Only those two shapes are repaired, and
every other note keeps its onset; otherwise the page is left unchanged.

The opposite case is a printed rest homr did not read: a voice then has a
silent hole of exactly that rest's value, between two of its own symbols that
bracket the glyph on the page. The rest is restored only when one lane fits.
"""
from __future__ import annotations

from fractions import Fraction
from xml.etree import ElementTree as ET

from .omr_instruments import measure_events
from .omr_text import note_position, parse_keep_comments
from .omr_ties import _key_alter, _meter
from .omr_vector import ACCIDENTALS, DOT, RESTS, STEP_GLYPHS, _staff_key, pitch_at, read_page, staff_boxes


def _lane(note):
    return note.findtext('staff', '1'), note.findtext('voice', '1')


def _onsets(measure, divisions):
    events, _, _ = measure_events(measure, divisions)
    return {id(n): (t, d) for t, d, n in events}


def _printed_head(glyphs, staves, x, y):
    """The single printed head under (x, y) with its staff, or None."""
    found = []
    for staff in staves:
        s = staff.space
        if not staff.top - 6 * s <= y <= staff.bottom + 6 * s:
            continue
        for g in glyphs:
            if g.char in STEP_GLYPHS and abs(g.x - x) <= 1.2 * s and abs(g.y - y) <= .75 * s:
                found.append((abs(g.y - y) / s, staff, g))
    # A head between two staves is seen from both; keep the staff whose lines
    # (with ledger room) actually hold it.
    by_head = {}
    for dist, staff, g in found:
        inside = staff.top - 4 * staff.space <= g.y <= staff.bottom + 4 * staff.space
        edge = min(abs(g.y - staff.top), abs(g.y - staff.bottom)) if not staff.top <= g.y <= staff.bottom else 0
        key = id(g)
        if key not in by_head or (inside, -edge) > by_head[key][0]:
            by_head[key] = ((inside, -edge), (dist, staff, g))
    found = sorted((entry for _, entry in by_head.values()), key=lambda item: item[0])
    # Chord neighbours are a step (half a space) apart: the nearest head must
    # be clearly nearer than the next one.
    if not found or found[0][0] > .3 or (len(found) > 1 and found[1][0] - found[0][0] < .35):
        return None
    _, staff, head = found[0]
    s = staff.space
    # A printed rest next to the head means the rest is real.
    if any(g.char in RESTS and abs(g.x - x) <= 2 * s and abs(g.y - y) <= 2.5 * s for g in glyphs):
        return None
    return staff, head


def _repair_measure(measure, divisions, meter, fifths, glyphs, staves, scale, receipt):
    before = _onsets(measure, divisions)
    notes = list(measure)
    located = []
    for n in measure.findall('note'):
        if n.find('grace') is not None or n.find('cue') is not None:
            continue
        pos = note_position(n)
        if pos is not None:
            located.append((n, pos[0] * scale[0], pos[1] * scale[1]))
    for rest, x, y in [(n, x, y) for n, x, y in located if n.find('rest') is not None]:
        if rest.find('rest').get('measure') == 'yes' or rest.find('chord') is not None:
            continue
        hit = _printed_head(glyphs, staves, x, y)
        if not hit:
            continue
        staff, head = hit
        s = staff.space
        at, length = before[id(rest)]
        clef, _ = _staff_key(glyphs, staff)
        if clef == 'perc':
            continue
        step, octave = pitch_at(staff, head.y, clef)
        # The head already read as a note: same written pitch, same lane,
        # starting where this rest ends (homr's chord positions drift a space).
        read = [n for n, nx, ny in located if n is not rest and n.find('pitch') is not None
                and n.findtext('pitch/step') == step and n.findtext('pitch/octave') == str(octave)
                and _lane(n) == _lane(rest) and before[id(n)][0] == at + length
                and abs(nx - head.x) <= 1.5 * s and abs(ny - head.y) <= 1.5 * s]
        if read:
            # Duplicate: the head is already a note. Drop the rest only if its
            # lane is overfull by exactly this rest and the others stay put.
            lane = _lane(rest)
            total = sum(d for t, d, n in measure_events(measure, divisions)[0]
                        if n.find('chord') is None and _lane(n) == lane)
            if total != meter + length:
                continue
            measure.remove(rest)
            after = _onsets(measure, divisions)
            ok = all(after.get(k) == (t - (length if (_lane(n) == lane and t > at) else 0), d)
                     for n in measure.findall('note') for k in [id(n)] for t, d in [before[k]])
            if not ok:
                measure.insert(notes.index(rest), rest)
                continue
            receipt.append({'note': rest.get('id'), 'reason': 'rest-on-read-head', 'action': 'removed'})
            notes = list(measure)
            continue
        # Missing chord tone: a second-voice rest right after a backup of its
        # own length, landing on a chord of the same onset and length.
        index = notes.index(rest)
        back = notes[index - 1] if index else None
        if back is None or back.tag != 'backup' or Fraction(int(back.findtext('duration')), divisions) != length:
            continue
        chord = [n for n in notes[:index - 1] if n.tag == 'note' and n.find('pitch') is not None
                 and before[id(n)] == (at, length) and n.findtext('staff', '1') == rest.findtext('staff', '1')]
        if not chord or chord[-1] is not notes[index - 2]:
            continue
        if any(g.char in ACCIDENTALS and 0 < head.left - g.right <= 2.5 * s and abs(g.y - head.y) <= .6 * s
               for g in glyphs):
            continue  # an explicit sign needs the accidental reader, not the key
        if any(n.findtext('pitch/step') == step and n.findtext('pitch/octave') == str(octave)
               for n in measure.findall('note') if n.find('pitch') is not None):
            continue  # an earlier sign on this line may still hold
        alter = _key_alter(fifths, step)
        if alter is None:
            continue
        saved = ET.tostring(measure)
        measure.remove(back)
        rest.remove(rest.find('rest'))
        pitch = ET.Element('pitch')
        ET.SubElement(pitch, 'step').text = step
        if alter:
            ET.SubElement(pitch, 'alter').text = str(alter)
        ET.SubElement(pitch, 'octave').text = str(octave)
        rest.insert(0, pitch)
        rest.insert(0, ET.Element('chord'))
        rest.find('voice').text = chord[-1].findtext('voice', '1')
        if chord[-1].find('type') is not None and rest.find('type') is not None:
            rest.find('type').text = chord[-1].findtext('type')
        after = _onsets(measure, divisions)
        if after.get(id(rest)) != (at, length) or any(after.get(k) != v for k, v in before.items() if k != id(rest)
                                                     and k in after):
            restored = ET.fromstring(saved)
            measure.clear()
            measure.attrib.update(restored.attrib)
            measure.extend(list(restored))
            notes = list(measure)
            before = _onsets(measure, divisions)
            continue
        receipt.append({'note': rest.get('id'), 'reason': 'rest-on-unread-head', 'action': 'chord-tone',
                        'pitch': f'{step}{"#" * max(alter, 0)}{"b" * max(-alter, 0)}{octave}'})
        notes = list(measure)
        before = after


def _restore_printed_rests(measure, divisions, meter, glyphs, staves, scale, receipt):
    """Insert a printed rest that homr skipped into the one lane with a matching hole."""
    events, _, _ = measure_events(measure, divisions)
    timing = {id(n): (t, d) for t, d, n in events}
    placed = []
    for n in measure.findall('note'):
        pos = note_position(n)
        if pos is not None and n.find('grace') is None:
            placed.append((n, pos[0] * scale[0], pos[1] * scale[1]))
    if not placed:
        return
    xs = [x for _, x, _ in placed]
    ys = [y for _, _, y in placed]
    for staff in staves:
        s = staff.space
        mine = [(n, x, y) for n, x, y in placed if staff.top - 6 * s <= y <= staff.bottom + 6 * s]
        if not mine or not any(staff.top - 2 * s <= y <= staff.bottom + 2 * s for _, _, y in mine):
            continue
        left, right = min(xs) - 2 * s, max(xs) + 2 * s
        for glyph in glyphs:
            if glyph.char not in RESTS or not left < glyph.x < right:
                continue
            if not staff.top - 3 * s <= glyph.y <= staff.bottom + 3 * s:
                continue
            if min(abs(glyph.y - st.center) for st in staves) != abs(glyph.y - staff.center):
                continue
            # A recognized rest near the glyph has read it (perhaps with a
            # different value); that is not a missing rest.
            if any(n.find('rest') is not None and abs(x - glyph.x) <= 1.6 * s and abs(y - glyph.y) <= 2.5 * s
                   for n, x, y in mine):
                continue
            value = RESTS[glyph.char]
            if value >= meter:
                continue
            dots = sum(g.char == DOT and 0 < g.left - glyph.right < .9 * s and abs(g.y - glyph.y) < .8 * s
                       for g in glyphs)
            if dots > 1:
                continue
            value = value * Fraction(3, 2) if dots else value
            fits = []
            lanes = {}
            for n, x, y in mine:
                if n.find('chord') is None:
                    lanes.setdefault(_lane(n), []).append((timing[id(n)], x, n))
            for lane, items in lanes.items():
                items.sort(key=lambda item: item[0][0])
                for (a, ax, an), (b, bx, bn) in zip(items, items[1:]):
                    end = a[0] + a[1]
                    if b[0] - end == value and ax + .3 * s < glyph.x < bx - .3 * s:
                        fits.append((lane, an, end))
            if len(fits) != 1:
                continue
            lane, before, at = fits[0]
            if any(t < at + value and at < t + d for t, d, n in events
                   if n.find('chord') is None and _lane(n) == lane):
                continue
            saved = {k: v for k, v in timing.items()}
            rest = ET.Element('note', id=f"{before.get('id')}-rest")
            ET.SubElement(rest, 'rest')
            ET.SubElement(rest, 'duration').text = str(int(value * divisions))
            types = {Fraction(4, 2**i): t for i, t in enumerate(('whole', 'half', 'quarter', 'eighth', '16th', '32nd'))}
            base = value / Fraction(3, 2) if dots else value
            if base not in types or (value * divisions).denominator != 1:
                continue
            ET.SubElement(rest, 'voice').text = lane[1]
            ET.SubElement(rest, 'type').text = types[base]
            if dots:
                ET.SubElement(rest, 'dot')
            ET.SubElement(rest, 'staff').text = lane[0]
            rest.append(ET.Comment(f' imgpos: {glyph.x / scale[0]:.0f}, {glyph.y / scale[1]:.0f} '))
            back = ET.Element('backup')
            ET.SubElement(back, 'duration').text = str(int(value * divisions))
            children = list(measure)
            index = children.index(before)
            while index + 1 < len(children) and children[index + 1].tag == 'note' and children[index + 1].find('chord') is not None:
                index += 1  # keep the chord's members attached to their head
            # Re-attack the cursor so every following element keeps its onset.
            measure.insert(index + 1, rest)
            measure.insert(index + 2, back)
            after = _onsets(measure, divisions)
            if after.get(id(rest)) != (at, value) or any(after.get(k) != v for k, v in saved.items()):
                measure.remove(rest)
                measure.remove(back)
                continue
            receipt.append({'note': rest.get('id'), 'reason': 'printed-rest-unread', 'action': 'rest-restored',
                            'value': str(value)})
            events, _, _ = measure_events(measure, divisions)
            timing = {id(n): (t, d) for t, d, n in events}
            placed.append((rest, glyph.x, glyph.y))
            mine.append((rest, glyph.x, glyph.y))


def apply_phantom_rests(xml, document, page_number, size):
    """Return page MusicXML and a receipt of rests repaired from printed heads."""
    glyphs, rows, _, _ = read_page(document, page_number)
    staves = staff_boxes(rows)
    if not staves or not any(g.char in STEP_GLYPHS for g in glyphs):
        return xml, []
    page = document[page_number - 1]
    try:
        if page.get_rotation():
            return xml, []
        w, h = page.get_size()
    finally:
        page.close()
    root = parse_keep_comments(xml)
    receipt = []
    for part in root.findall('part'):
        divisions, meter, fifths = 1, None, None
        for measure in part.findall('measure'):
            for attrs in measure.findall('attributes'):
                divisions = int(attrs.findtext('divisions', str(divisions)))
                meter = _meter(attrs, meter)
                if attrs.find('key/fifths') is not None:
                    fifths = int(attrs.findtext('key/fifths'))
            if meter is None or any(el.tag == 'attributes' for el in list(measure)[1:]
                                    if list(measure).index(el) > 0 and el.find('divisions') is not None):
                continue
            scale = (w / size[0], h / size[1])
            _repair_measure(measure, divisions, meter, fifths, glyphs, staves, scale, receipt)
            _restore_printed_rests(measure, divisions, meter, glyphs, staves, scale, receipt)
    return (ET.tostring(root, encoding='unicode'), receipt) if receipt else (xml, [])
