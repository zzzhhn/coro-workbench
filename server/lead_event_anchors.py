"""Identify unchanged GAME lead events on the recording clock, not by score bar or job ID."""
import math
import re

from .storage import read_json


def _milliseconds(value):
    if type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 86400:
        return math.floor(1000 * value + .5)


def vowel_links(notes, timing):
    """Two pitches of one raw vowel share its exact decoder identity and clock seam."""
    clock = {}
    for row in timing:
        name = row.get('noteId')
        clock[name] = row if name not in clock else None
    result = {}
    for a, b in zip(notes, notes[1:]):
        if (not a.get('slurTo') or a['slurTo'] != b['id'] or b.get('slurTo')
                or a.get('origin') != 'transcribed' or b.get('origin') != 'transcribed'
                or a.get('vocalDelivery') or b.get('vocalDelivery') or b.get('lyric')
                or type(a.get('midi')) is not int or type(b.get('midi')) is not int
                or not 1 <= abs(a['midi'] - b['midi']) <= 5
                or abs(a['start'] + a['duration'] - b['start']) > 1e-6):
            continue
        x, y = clock.get(a['id']), clock.get(b['id'])
        if (x and y and x.get('fallback') is False and y.get('fallback') is False
                and x.get('sourceIds') and x['sourceIds'] == y.get('sourceIds')
                and x.get('wordId') == y.get('wordId')
                and _milliseconds(x.get('sourceEndSeconds')) is not None
                and _milliseconds(x['sourceEndSeconds']) == _milliseconds(y.get('sourceStartSeconds'))):
            result[b['id']] = a['id']
    return result


def attach_lead_event_anchors(directory, project, upload_hash):
    source = project.get('source') or {}
    if source.get('kind') != 'audio' or not isinstance(upload_hash, str) or not re.fullmatch('[a-f0-9]{64}', upload_hash):
        return project
    part = next((p for p in project.get('parts', []) if p.get('id') == 'game-vocals' and p.get('role') == 'lead'), None)
    if not part:
        return project
    notes = {n['id']: n['midi'] for n in part['notes'] if n.get('origin') == 'transcribed' and type(n.get('midi')) is int}
    try:
        timing = read_json(directory / 'game/score-evidence.json')['details']['timing']
        if not isinstance(timing, list) or len(timing) > 100_000:
            return project
        links = vowel_links(part['notes'], timing)
        seen, anchors = set(), []
        for row in timing:
            key = row['noteId']
            if key not in notes or row.get('fallback') is not False:
                continue
            if key in seen:
                return project
            seen.add(key)
            start, end = (_milliseconds(row.get(field)) for field in ('sourceStartSeconds', 'sourceEndSeconds'))
            if start is not None and end is not None and end > start:
                anchor = {'noteId': key, 'startMs': start, 'endMs': end, 'midi': notes[key]}
                if key in links:
                    anchor['vowelFrom'] = links[key]
                anchors.append(anchor)
    except (OSError, KeyError, TypeError, ValueError):
        return project
    if not anchors:
        return project
    analysis = {**(source.get('analysis') or {}), 'leadEventAnchors': {'version': 'lead-event-anchors-1',
                'partId': 'game-vocals', 'uploadSha256': upload_hash, 'notes': anchors}}
    return {**project, 'source': {**source, 'analysis': analysis}}
