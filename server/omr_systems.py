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
    from .omr_vector import (instrument_name, instrument_rows, read_page,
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
        names = [''] * len(staves)
        instruments, spans_by_system = [], []
        for row in rows:
            line, system_spans = [], []
            for label, spans in row:
                name = instrument_name(label)
                line.append(name)
                system_spans.append(list(spans))
                for index in spans:
                    names[index] = name
            instruments.append(line)
            spans_by_system.append(system_spans)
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
        })
    return plan


def split_page(image_path: Path, plan: dict, destination: Path) -> list[dict]:
    """Write one crop per system and return crop geometry for mapping back."""
    from PIL import Image

    from .omr_vector import printed_part_names  # noqa: F401  (documented dependency)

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
            # Page points -> pixels; the page plan carries the PDF geometry.
            # The plan is in PDF points; the page image is rendered at `scale`.
            y0 = int(max(0, (top - 2.6 * space) * scale))
            y1 = int(min(height, (bottom + 2.6 * space) * scale))
            target = destination / f'page-{plan["page"]:03d}-system-{number:02d}.png'
            source.crop((0, y0, width, y1)).save(target)
            crops.append({'path': target, 'page': plan['page'], 'system': number,
                          'y0': y0, 'y1': y1, 'width': width, 'height': y1 - y0,
                          'staves': staves,
                          'names': [plan['names'][index] for index in group],
                          'instruments': plan['instruments'][number - 1],
                          'spans': plan['spans'][number - 1]})
    return crops
