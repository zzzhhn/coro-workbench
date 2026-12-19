"""Expose an existing audio-only two-to-one spelling for listening, never as a new Solo decision."""
import logging
import math
import re
from collections import Counter

from .lead_event_anchors import _milliseconds
from .separator_stems import file_sha256
from .storage import Cancelled, read_json

VERSION = 'vocal-pair-review-1'
FIELD = 'notationPairReview'
PART = 'game-vocals'


def _digest(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def _index(rows, key):
    result = {r[key]: r for r in rows}
    return result if len(result) == len(rows) else {}


def pair_review(project, raw, details, upload, vocal):
    source = project.get('source') or {}
    a = source.get('analysis') or {}
    model = a.get('game') or {}
    anchors = a.get('leadEventAnchors') or {}
    if (source.get('kind') != 'audio' or not _digest(vocal) or not _digest(upload)
            or anchors.get('version') != 'lead-event-anchors-1' or anchors.get('partId') != PART
            or anchors.get('uploadSha256') != upload or not details.get('version')
            or model.get('notationVersion') != details['version']):
        return None
    for evidence in (raw, model.get('inference') or {}):
        if (evidence.get('sourceSha256') != vocal or evidence.get('referenceUsed') is not False
                or evidence.get('model') != 'medium' or evidence.get('steps') != 8 or evidence.get('thresholds') != [.2, .2]):
            return None
    parts = [p for p in project.get('parts', []) if p.get('id') == PART and p.get('role') == 'lead']
    if len(parts) != 1:
        return None
    notes = _index(parts[0]['notes'], 'id')
    timing = _index(details['timing'], 'noteId')
    bound = _index(anchors['notes'], 'noteId')
    owners = Counter(i for t in details['timing'] for i in t.get('sourceIds', []))
    events = {f'game-{i}': (i, e) for i, e in enumerate(raw['events'])}
    seconds = project['originalAudio']['duration']
    rows = []
    for decision in details.get('perception', []):
        ids = decision.get('sourceIds')
        if (decision.get('action') != 'unworded-onset-approach' or not isinstance(ids, list) or len(ids) != 2
                or any(i not in events or owners[i] != 1 for i in ids)):
            continue
        host = '~'.join(ids)
        n, t, anchor = notes.get(host), timing.get(host), bound.get(host)
        (i, first), (j, last) = (events[s] for s in ids)
        if (not n or not t or not anchor or n.get('vocalDelivery') == 'spoken'
                or n.get('origin') != 'transcribed' or t.get('fallback') is not False
                or t.get('sourceIds') != ids or j != i + 1 or type(first.get('segment')) is not int
                or first['segment'] != last.get('segment') or not 1 <= last['midi'] - first['midi'] <= 3
                or decision.get('sourcePitches') != [first['midi'], last['midi']]
                or not n['midi'] == anchor['midi'] == decision.get('scorePitch') == last['midi']):
            continue
        if (not math.isfinite(seconds) or any(not (type(e['midi']) is int and 0 <= e['midi'] <= 127
                and 0 <= e['start'] < e['end'] <= seconds + .001) for e in (first, last))
                or first['start'] >= last['start'] or abs(first['end']-last['start']) > .025001):
            continue
        items = [{'id': key, 'midi': e['midi'], 'startMs': _milliseconds(e['start']), 'endMs': _milliseconds(e['end'])}
                 for key, e in zip(ids, (first, last))]
        if (any(v['endMs'] is None or v['startMs'] is None or v['endMs'] <= v['startMs'] for v in items)
                or not items[0]['startMs'] == anchor['startMs'] == _milliseconds(t.get('sourceStartSeconds')) == _milliseconds(decision.get('startSeconds'))
                or not items[1]['endMs'] == anchor['endMs'] == _milliseconds(t.get('sourceEndSeconds')) == _milliseconds(decision.get('endSeconds'))):
            continue
        rows.append({'noteId': host, 'midi': n['midi'], 'startBeat': n['start'], 'durationBeats': n['duration'], 'raw': items})
    if not rows or len(rows) > 512 or len({row['noteId'] for row in rows}) != len(rows):
        return None
    return {'version': VERSION, 'partId': PART, 'uploadSha256': upload, 'sourceVocalSha256': vocal, 'pairs': rows}


def attach(directory, project, upload):
    source = project.get('source') or {}; analysis = source.get('analysis') or {}; value = None
    try:
        if source.get('kind') == 'audio' and 'leadEventAnchors' in analysis:
            details = read_json(directory/'game/score-evidence.json')['details']
            if any(d.get('action') == 'unworded-onset-approach' for d in details.get('perception', [])):
                stem = directory/'stem-vocals.wav'; raw = read_json(directory/'game/raw.json')
                if (not stem.is_symlink() and str(stem.resolve()) == raw.get('sourceAudio')
                        == analysis.get('game', {}).get('inference', {}).get('sourceAudio')):
                    value = pair_review(project, raw, details, upload, file_sha256(stem))
    except Cancelled:
        raise
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        logging.warning('Cannot bind the raw vocal pair to this score; no pair audition available')
    if value == analysis.get(FIELD):
        return project
    out = dict(analysis)
    if value is None:
        out.pop(FIELD, None)
    else:
        out[FIELD] = value
    return {**project, 'source': {**source, 'analysis': out}}
