#!/usr/bin/env python3
"""Score a recognized MusicXML against the printed vector layer of its PDF.

For an engraved (born-digital) PDF every notehead and rest is a SMuFL glyph at
an exact position, so the page itself is the reference. This compares:

  * notehead recall      printed heads that a recognized note covers
  * note precision       recognized notes that sit on a printed head
  * pitch agreement      of the matched notes, same step/octave/accidental
  * rest recall          printed rests that a recognized rest covers

Positions are compared on the page, not by measure number, because a wrong
bar split is itself one of the errors under test.

    python scripts/audit-omr-vector.py --pdf score.pdf --job data/omr/<id>
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server.omr_vector import (ACCIDENTALS, CLEF_BASE, CLEFS, STEP_GLYPHS, STEPS,
                               staff_boxes, read_page)


@dataclass
class Printed:
    page: int
    x: float
    y: float
    staff: int
    kind: str          # note / rest
    step: str | None
    octave: int | None
    alter: int
    part: str = ''     # printed instrument (reference) or recognized part name


def _key_fifths(glyphs, staff, clef):
    s = staff.space
    start = clef.right if clef else staff.left
    zone = [g for g in glyphs if g.char in ACCIDENTALS
            and start - .2 * s <= g.left <= staff.left + 14 * s
            and staff.top - 3 * s <= g.y <= staff.bottom + 3 * s]
    zone.sort(key=lambda g: g.left)
    sharps = sum(1 for g in zone if g.char == 0xE262)
    flats = sum(1 for g in zone if g.char in (0xE260, 0xE264))
    if sharps and not flats:
        return min(7, sharps)
    if flats and not sharps:
        return -min(7, flats)
    return 0


def _staff_clef(glyphs, staff):
    s = staff.space
    found = [g for g in glyphs if g.char in CLEFS
             and staff.left - 4 * s <= g.left <= staff.left + 9 * s
             and staff.top - 2.5 * s <= g.y <= staff.bottom + 2.5 * s]
    found.sort(key=lambda g: g.left)
    return (CLEFS[found[0].char], found[0]) if found else ('G', None)


def _alter_for(step, octave, fifths):
    if fifths > 0 and step in 'FCGDAEB'[:fifths]:
        return 1
    if fifths < 0 and step in 'BEADGCF'[:-fifths]:
        return -1
    return 0


def printed_events(document, page_count):
    """Every printed notehead and rest, with its pitch and owning staff."""
    from server.omr_systems import system_plan

    plan = {page['page']: page for page in (system_plan(document, list(range(1, page_count + 1))) or [])}
    out = []
    for page_number in range(1, page_count + 1):
        glyphs, rows, _stems, _beams = read_page(document, page_number)
        staves = staff_boxes(rows)
        names = plan.get(page_number, {}).get('names') or [''] * len(staves)
        info = []
        for staff in staves:
            clef, glyph = _staff_clef(glyphs, staff)
            info.append((staff, clef, _key_fifths(glyphs, staff, glyph)))
        centres = [((staff.top + staff.bottom) / 2, staff, clef, fifths, names[index] if index < len(names) else '')
                   for index, (staff, clef, fifths) in enumerate(info)]
        for glyph in glyphs:
            if glyph.char not in STEP_GLYPHS and glyph.char not in (0xE4E3, 0xE4E4, 0xE4E5, 0xE4E6, 0xE4E7):
                continue
            owners = [entry for entry in centres if entry[1].left <= glyph.left <= entry[1].right]
            if not owners:
                continue
            _, staff, clef, fifths, name = min(owners, key=lambda entry: abs(entry[0] - glyph.y))
            s = staff.space
            if clef == 'perc' or not staff.top - 5 * s <= glyph.y <= staff.bottom + 5 * s:
                continue
            if glyph.char in STEP_GLYPHS:
                position = round((staff.bottom - glyph.y) / (s / 2))
                octave, index = CLEF_BASE[clef]
                index += position
                octave += index // 7
                step = STEPS[index % 7]
                alter = _alter_for(step, octave, fifths)
                for mark in glyphs:
                    if mark.char in ACCIDENTALS and mark.left < glyph.left \
                            and abs(mark.y - glyph.y) <= .55 * s \
                            and glyph.left - mark.right <= 1.6 * s:
                        alter = ACCIDENTALS[mark.char]
                out.append(Printed(page_number - 1, glyph.x, glyph.y, id(staff),
                                   'note', step, octave, alter, name))
            else:
                out.append(Printed(page_number - 1, glyph.x, glyph.y, id(staff),
                                   'rest', None, None, 0, name))
    return out


def recognized_events(job: Path):
    review = json.loads((job / 'review.json').read_text(encoding='utf-8'))
    xml = ET.parse(job / 'recognized.musicxml').getroot()
    headers = {node.get('id'): node.findtext('part-name') or '' for node in xml.findall('part-list/score-part')}
    part_names = [headers.get(part.get('id'), '') for part in xml.findall('part')]
    found = {}
    for part in xml.findall('part'):
        for measure in part.findall('measure'):
            for note in measure.findall('note'):
                ref = note.get('id')
                if not ref:
                    continue
                pitch = note.find('pitch')
                if pitch is None:
                    found[ref] = ('rest', None, None, 0)
                    continue
                found[ref] = ('note', pitch.findtext('step'),
                              int(pitch.findtext('octave')),
                              int(pitch.findtext('alter') or 0))
    pages = {entry['page']: entry for entry in review['pages']}
    out = []
    for entry in review['notes']:
        kind = found.get(entry['ref'])
        if kind is None:
            continue
        page = pages.get(entry['page'])
        if page is None or not entry['point']:
            continue
        scale_x = 9921.0 / page['width']
        scale_y = 14031.0 / page['height']
        out.append(Printed(entry['page'], entry['point'][0] * scale_x,
                           entry['point'][1] * scale_y, entry['partIndex'] * 100 + entry['staff'],
                           kind[0], kind[1], kind[2], kind[3],
                           part_names[entry['partIndex']] if entry['partIndex'] < len(part_names) else ''))
    return out


def _instrument(name: str) -> str:
    """Printed label or part name -> one comparable instrument family."""
    from server.omr_vector import instrument_name

    base = instrument_name(name or '')
    # `Crystal Synthesizer 2` and the printed `Synth.` of the second synth both
    # land on the synth family; the ordinal is checked separately.
    return base.rstrip(' 0123456789')


def align(reference, candidate, tolerance):
    """One-to-one greedy match by page, kind and printed position.

    Matching by position first and pitch second keeps a wrong pitch from also
    being counted as a missing note.
    """
    pairs = []
    by_page = {}
    for index, item in enumerate(candidate):
        by_page.setdefault((item.page, item.kind), []).append((index, item))
    for target in reference:
        for index, item in by_page.get((target.page, target.kind), []):
            gap = ((item.x - target.x) ** 2 + (item.y - target.y) ** 2) ** .5
            if gap <= tolerance:
                pairs.append((gap, id(target), index, target, item))
    pairs.sort(key=lambda pair: pair[0])
    used_ref, used_rec, matched, pitch_ok, per_page = set(), set(), 0, 0, {}
    same_part = 0
    for gap, ref_key, index, target, item in pairs:
        if ref_key in used_ref or index in used_rec:
            continue
        used_ref.add(ref_key)
        used_rec.add(index)
        matched += 1
        entry = per_page.setdefault(target.page, [0, 0, 0])
        entry[0] += 1
        if _instrument(target.part) == _instrument(item.part):
            same_part += 1
            entry[2] += 1
        if target.kind == 'note' and (item.step, item.octave, item.alter) == (target.step, target.octave, target.alter):
            pitch_ok += 1
            entry[1] += 1
    return matched, pitch_ok, per_page, same_part


def pitch_multiset(reference, recognized, by_part=False):
    """Per page, how many written pitches the engine got, independent of bar and part.

    Position matching is confounded by note count: a score that invents extra
    notes lands more of them near printed heads. Comparing the multiset of
    written pitches per page answers the musical question without that bias.
    """
    from collections import Counter

    key = (lambda item: (item.page, _instrument(item.part), item.step, item.octave, item.alter)) if by_part \
        else (lambda item: (item.page, item.step, item.octave, item.alter))
    expected = Counter(key(item)
                       for item in reference if item.kind == 'note')
    got = Counter(key(item)
                  for item in recognized if item.kind == 'note')
    common = sum((expected & got).values())
    return {
        'recall': round(common / max(1, sum(expected.values())), 4),
        'precision': round(common / max(1, sum(got.values())), 4),
        'printedNotes': sum(expected.values()),
        'recognizedNotes': sum(got.values()),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pdf', required=True)
    parser.add_argument('--job', required=True)
    parser.add_argument('--json', action='store_true')
    parser.add_argument('--skip-part', action='append', default=[],
                        help='printed instrument to leave out (e.g. Drumset: homr reads it as pitched)')
    args = parser.parse_args()
    import pypdfium2

    document = pypdfium2.PdfDocument(args.pdf)
    try:
        printed = printed_events(document, len(document))
    finally:
        document.close()
    recognized = recognized_events(Path(args.job))
    skipped = {_instrument(name) for name in args.skip_part}
    if skipped:
        printed = [item for item in printed if _instrument(item.part) not in skipped]
        recognized = [item for item in recognized if _instrument(item.part) not in skipped]
    note_ref = [item for item in printed if item.kind == 'note']
    rest_ref = [item for item in printed if item.kind == 'rest']
    # One staff space in the reference PDF's points. homr's positions are
    # attention centres, not notehead centres, so a one-space radius is the
    # honest match window; tighter only measures registration, not reading.
    tolerance = 83.0
    note_match, note_pitch, note_pages, note_part = align(note_ref, recognized, tolerance)
    rest_match, _, _, _ = align(rest_ref, recognized, tolerance)
    note_extra = max(0, sum(1 for item in recognized if item.kind == 'note') - note_match)
    per_page = [{'page': page + 1, 'reference': sum(1 for item in note_ref if item.page == page),
                 'matched': counts[0], 'pitch': counts[1], 'samePart': counts[2]}
                for page, counts in sorted(note_pages.items())]
    result = {
        'printedNotes': len(note_ref), 'printedRests': len(rest_ref),
        'recognizedNotes': sum(1 for item in recognized if item.kind == 'note'),
        'recognizedRests': sum(1 for item in recognized if item.kind == 'rest'),
        'noteRecall': round(note_match / max(1, len(note_ref)), 4),
        'notePrecision': round(1 - note_extra / max(1, len(recognized)), 4),
        'pitchAgreement': round(note_pitch / max(1, note_match), 4),
        # Of the notes found on the page, how many landed in the instrument
        # printed at that position. Position recall cannot see a part shift,
        # because a shifted note keeps its page coordinates.
        'partAgreement': round(note_part / max(1, note_match), 4),
        'restRecall': round(rest_match / max(1, len(rest_ref)), 4),
        'pages': per_page,
        'pitchMultiset': pitch_multiset(reference=note_ref, recognized=recognized),
        'pitchMultisetByPart': pitch_multiset(reference=note_ref, recognized=recognized, by_part=True),
        'skipped': sorted(skipped),
    }
    print(json.dumps(result, ensure_ascii=False) if args.json else
          "\n".join(f"{key}: {value}" for key, value in result.items()))


if __name__ == '__main__':
    main()
