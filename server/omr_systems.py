"""Recognize one system at a time when a page's systems have different staves.

homr groups staves per page. On a conductor's score whose systems carry
different instrumentations (page 1 of "Out of Time": 7 staves, then 7 with a
different set) that grouping collapses the whole page into one part, and the
piece ends up with 315 bars instead of 88. Recognizing each system separately
keeps the grouping right; server/omr_system_merge joins those runs.

The system boundaries come from the engraved PDF itself. A page that is not
engraved (a scan or a photo) has no vector layer and is left to homr unchanged.
"""
from __future__ import annotations

from pathlib import Path

# A page needs at least this much of a mismatch to be worth re-recognizing.
MIN_SYSTEMS = 2


def system_plan(document, page_numbers: list[int]) -> list[dict] | None:
    """Per page: bands, staves, printed names — or None when nothing is engraved."""
    from .omr_vector import (brace_openers, instrument_name, instrument_rows, read_page,
                             staff_boxes, system_bands, system_groups)

    plan = []
    for page_number in page_numbers:
        try:
            _glyphs, rows, _stems, _beams = read_page(document, page_number)
            staves = staff_boxes(rows)
            if not staves:
                return None
            bands = system_bands(document, page_number, staves)
            groups = system_groups(staves, bands)
        except Exception:  # an unreadable vector layer must not block recognition
            return None
        if not groups:
            return None
        rows = instrument_rows(document, page_number, staves, groups)
        openers = brace_openers(document, page_number, staves)
        names = [''] * len(staves)
        instruments, spans_by_system, braced = [], [], []
        for row in rows:
            line, system_spans, line_braced = [], [], []
            for label, spans in row:
                name = instrument_name(label)
                line.append(name)
                system_spans.append(list(spans))
                line_braced.append(spans[0] in openers)
                for index in spans:
                    names[index] = name
            instruments.append(line)
            spans_by_system.append(system_spans)
            braced.append(line_braced)
        page_width, page_height = document[page_number - 1].get_size()
        plan.append({
            'page': page_number,
            'pageWidth': page_width,
            'pageHeight': page_height,
            'groups': [[staves.index(staff) for staff in group] for group in groups],
            'staves': [{'top': staff.top, 'bottom': staff.bottom, 'space': staff.space,
                        'left': staff.left, 'right': staff.right,
                        'beats': staff.beats, 'beat_type': staff.beat_type} for staff in staves],
            'names': names,
            'instruments': instruments,
            'spans': spans_by_system,
            'keys': _instrument_keys(instruments, braced),
        })
    _name_instruments(plan)
    return plan


def _name_instruments(plan: list[dict]) -> None:
    """Turn per-system instrument keys into one display name per instrument.

    An instrument printed alone under its label keeps that name; several
    under one label are numbered by first appearance ("Crystal Synthesizer 2").
    The display name is also the merge key, so every page joins on it.
    """
    seen: dict[str, list[tuple]] = {}
    for page in plan:
        for line in page['keys']:
            for key in line:
                classes = seen.setdefault(key[0], [])
                if key not in classes:
                    classes.append(key)
    names = {key: (base if len(classes) == 1 else f'{base} {number}')
             for base, classes in seen.items() for number, key in enumerate(classes, 1)}
    for page in plan:
        page['keys'] = [[names[key] for key in line] for line in page['keys']]
        page['order'] = list(dict.fromkeys(key for line in page['keys'] for key in line))


def _instrument_keys(rows, braced=None):
    """One identity per printed instrument within each system.

    A repeated label ("Synth." three times) is several instruments: each has
    its own part in the engraver's score. The identity is the label, whether
    its staff opens a brace (a multi-staff instrument), and its ordinal among
    equal labels of that kind in the system. A system that hides some of them
    keeps the others apart by the brace.
    """
    out = []
    for index, line in enumerate(rows):
        flags = (braced or [])[index] if index < len(braced or []) else [False] * len(line)
        counts, keys = {}, []
        for name, opens in zip(line, flags):
            kind = (name or 'Voice', bool(opens))
            ordinal = counts.get(kind, 0)
            counts[kind] = ordinal + 1
            keys.append((kind[0], kind[1], ordinal))
        out.append(keys)
    return out


def split_page(image_path: Path, plan: dict, destination: Path) -> list[dict]:
    """Write one crop per system and return crop geometry for mapping back."""
    from PIL import Image

    with Image.open(image_path) as image:
        source = image.convert('RGB')
    width, height = source.size
    scale = width / plan['pageWidth']
    crops = []
    for number, group in enumerate(plan['groups'], 1):
        staves = [plan['staves'][index] for index in group]
        top = min(staff['top'] for staff in staves)
        bottom = max(staff['bottom'] for staff in staves)
        space = staves[0]['space']
        # Crop to the midpoint of the gap to the neighbouring system: wide
        # enough for ledger lines, stems and slurs above or below the staff,
        # and never into the next system's staves.
        above = [staff['bottom'] for staff in plan['staves'] if staff['bottom'] < top]
        below = [staff['top'] for staff in plan['staves'] if staff['top'] > bottom]
        upper = top - 6 * space if not above else (max(above) + top) / 2
        lower = bottom + 6 * space if not below else (min(below) + bottom) / 2
        y0 = int(max(0, upper * scale))
        y1 = int(min(height, lower * scale))
        target = destination / f'page-{plan["page"]:03d}-system-{number:02d}.png'
        source.crop((0, y0, width, y1)).save(target)
        # Printed staff centres in crop pixels and each instrument's staves as
        # positions within this system, for regrouping homr's parts.
        local = {index: position for position, index in enumerate(group)}
        crops.append({'path': target, 'page': plan['page'], 'system': number,
                      'y0': y0, 'y1': y1, 'width': width, 'height': y1 - y0,
                      'staves': staves,
                      'centres': [(staff['top'] + staff['bottom']) / 2 * scale - y0 for staff in staves],
                      'localSpans': [[local[index] for index in span] for span in plan['spans'][number - 1]],
                      'names': [plan['names'][index] for index in group],
                      'instruments': plan['instruments'][number - 1],
                      'spans': plan['spans'][number - 1],
                      'keys': plan['keys'][number - 1]})
    return crops
