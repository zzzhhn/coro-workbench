"""Route whole GAME attacks inside reproducible separator swaps to review, not to a singer."""
from bisect import bisect_right
from collections import Counter
import math
import re

from .lead_ownership import PART_ID, VERSION as OWNERSHIP_VERSION
from .separator_conflict import FIELD, VERSION as CROSS_VERSION

REASON = 'separator-disagreement'


def _finite(n):
    return isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n)


def _spans(value, duration):
    if not isinstance(value, list) or not 0 < len(value) <= 10_000:
        return
    end = 0
    for pair in value:
        if (not isinstance(pair, (list, tuple)) or len(pair) != 2 or not all(_finite(v) for v in pair)
                or not end <= pair[0] < pair[1] <= duration + 1e-5):
            return
        end = pair[1]
    return value


def attach(project, request):
    source = project.get('source') or {}
    if request.get('vocal_crosscheck') is not True or source.get('kind') != 'audio':
        return project
    analysis = source.get('analysis') or {}
    cross = analysis.get(FIELD) or {}
    anchors = analysis.get('leadEventAnchors') or {}
    game = (analysis.get('game') or {}).get('inference') or {}
    upload, vocal = request.get('uploadSha256'), cross.get('sourceVocalSha256')
    duration = cross.get('durationSeconds')
    if (cross.get('version') != CROSS_VERSION or cross.get('status') != 'checked'
            or type(cross.get('windows')) is not int or not 2 <= cross['windows'] <= 10_000
            or not _finite(duration) or not 0 < duration <= 86_400
            or not isinstance(upload, str) or not re.fullmatch('[a-f0-9]{64}', upload)
            or not isinstance(vocal, str) or not re.fullmatch('[a-f0-9]{64}', vocal)
            or cross.get('uploadSha256') != upload or anchors.get('uploadSha256') != upload
            or anchors.get('version') != 'lead-event-anchors-1' or anchors.get('partId') != PART_ID
            or game.get('sourceSha256') != vocal or game.get('referenceUsed') is not False
            or game.get('model') != 'medium' or game.get('steps') != 8):
        return project
    # A cross-check can cover a cropped analysis of a longer recording. Its end is not necessarily EOF.
    audio_length = (project.get('originalAudio') or {}).get('duration')
    if not _finite(audio_length) or duration > audio_length + .011:
        return project
    covered, swaps = _spans(cross.get('covered'), duration), _spans(cross.get('intervals'), duration)
    if not covered or not swaps:
        return project
    coverage_starts = [p[0] for p in covered]
    for lo, hi in swaps:
        k = bisect_right(coverage_starts, lo) - 1
        if k < 0 or hi > covered[k][1]:
            return project
    prior = analysis.get('leadOwnership', {'version': OWNERSHIP_VERSION, 'partId': PART_ID, 'intervals': []})
    if (not isinstance(prior, dict) or prior.get('version') != OWNERSHIP_VERSION or prior.get('partId') != PART_ID
            or not isinstance(prior.get('intervals'), list) or any(not isinstance(s, dict) for s in prior['intervals'])):
        return project
    parts = [p for p in project.get('parts', []) if p.get('id') == PART_ID and p.get('role') == 'lead']
    if len(parts) != 1:
        return project
    notes = {n['id']: n for n in parts[0]['notes']}
    rows = anchors.get('notes')
    if (len(notes) != len(parts[0]['notes']) or not isinstance(rows, list) or len(rows) > 100_000):
        return project
    counts = Counter()
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            return project
        key, pitch, a, b = (row.get(k) for k in ('noteId', 'midi', 'startMs', 'endMs'))
        if (not isinstance(key, str) or not key or key in seen or type(pitch) is not int or not 0 <= pitch <= 127
                or type(a) is not int or type(b) is not int or not 0 <= a < b <= 86_400_000):
            return project
        seen.add(key)
        counts[a, b, pitch] += 1

    starts = [lo * 1000 for lo, _ in swaps]
    groups = [[] for _ in swaps]
    for row in rows:
        key, pitch, a, b = (row[k] for k in ('noteId', 'midi', 'startMs', 'endMs'))
        n = notes.get(key)
        if (not n or n.get('origin') != 'transcribed' or n.get('midi') != pitch or n.get('velocity', 0) <= 0
                or counts[a, b, pitch] != 1):
            continue
        k = bisect_right(starts, a + 1e-7) - 1
        if k >= 0 and b <= swaps[k][1] * 1000 + 1e-7:
            groups[k].append(n)
    new = [{'reason': REASON, 'startBeat': min(n['start'] for n in g),
            'endBeat': max(n['start'] + n['duration'] for n in g), 'noteIds': [n['id'] for n in g]}
           for g in groups if g]
    intervals = [s for s in prior['intervals'] if s.get('reason') != REASON] + new
    if intervals == prior['intervals'] or len(intervals) > 10_000:
        return project
    return {**project, 'source': {**source, 'analysis': {**analysis, 'leadOwnership': {**prior, 'intervals': intervals}}}}
