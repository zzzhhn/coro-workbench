"""Recover a brief change of pitch flattened into two identical transcribed attacks."""
from zipfile import BadZipFile

import numpy as np


def _track(path):
    with np.load(path, allow_pickle=False) as a:
        t, f, confidence = (a[key] for key in ('time', 'f0', 'activation'))
    if (t.ndim != 1 or not len(t) or f.shape != t.shape or confidence.shape != t.shape
            or not np.isfinite(t).all() or not np.all(np.diff(t) > 0)):
        raise ValueError('Invalid pitch clock')
    return t, np.where((f > 40) & (confidence >= .3), 69 + 12 * np.log2(np.maximum(f, 40) / 440), np.nan)


def _slice(track, start, stop):
    t, pitch = track
    if t[0] > start + .016 or t[-1] < stop - .016:
        return t[:0], pitch[:0]
    i, j = np.searchsorted(t, (start, stop))
    return t[i:j], pitch[i:j]


def _landing(track, start, stop, midi):
    # Require a continuous plateau, not just a median over a scoop or a gap.
    t, p = _slice(track, start, stop)
    # An unvoiced final consonant can occupy the end of the syllable.
    # Discount a short suffix only after uninterrupted voicing from the
    # attack. Do not trim an internal dropout or move the word boundary.
    live = np.flatnonzero(np.isfinite(p))
    if len(live) * 3 >= len(p) * 2 and len(live) and live[-1] == len(live) - 1:
        t, p = t[:len(live)], p[:len(live)]
    voiced = p[np.isfinite(p)]
    if len(voiced) < 8 or len(voiced) < len(p) * .7:
        return
    target = round(float(np.median(voiced)))
    if not 2 <= abs(target - midi) <= 4 or np.mean(abs(p - midi) < .65) > .2:
        return
    mask = abs(p - target) <= .56
    if mask.mean() < .55:
        return
    hits = t[mask]
    if any(seg[-1] - seg[0] >= .069 for seg in np.split(hits, np.where(np.diff(hits) > .016)[0] + 1)):
        return target


def recover_repeated_attacks(directory, project, audit):
    """Only use time-aligned audio, prior to committing word and audition metadata."""
    analysis = project.get('source', {}).get('analysis', {})
    anchors = analysis.get('leadEventAnchors') or {}
    part = next((v for v in project['parts'] if v['id'] == anchors.get('partId') and v['role'] == 'lead'), None)
    if not part or not anchors.get('notes') or project.get('arrangement'):
        return project
    try:
        mix, lead, backing = [_track(directory / d / 'vocals-fcpe.npz') for d in ('game', 'branch-scores', 'backing')]
    except (OSError, KeyError, ValueError, EOFError, BadZipFile):
        return project
    clock = {a['noteId']: a for a in anchors['notes']}
    notes = part['notes']
    protected = {n.get(k) for n in notes for k in ('tieTo', 'slurTo')}
    protected.update(g['noteId'] for g in analysis.get('leadOnsetPreview', {}).get('gestures', []))
    edits = {}
    # Check either side of a repeated pitch. A decoder can copy the
    # landing backwards onto a short pickup, or miss the landing itself.
    # Do not reverse a pair if the other member is also questionable.
    for index, n in enumerate(notes):
        before = notes[index - 1] if index else None
        after = notes[index + 1] if index + 1 < len(notes) else None
        key, midi = n['id'], n.get('midi')
        neighbor = before if before and before.get('midi') == midi else after
        if not neighbor or neighbor['id'] in protected or neighbor['id'] in edits:
            continue
        left, right = (neighbor, n) if neighbor is before else (n, neighbor)
        a = clock.get(key)
        if (not a or a['midi'] != midi or type(midi) is not int or neighbor.get('midi') != midi
                or key in protected or a.get('vowelFrom')
                or any(v.get('origin') != 'transcribed' or v.get('vocalDelivery') or v.get('lyric')
                       or v.get('tieTo') or v.get('slurTo') or v.get('sourceRef') for v in (neighbor, n))
                or abs(left['start'] + left['duration'] - right['start']) > 1e-6):
            continue
        start, stop = a['startMs'] / 1000, a['endMs'] / 1000
        if not .10 <= stop - start <= .34:
            continue
        target = _landing(lead, start, stop, midi)
        if target is None or target != _landing(mix, start, stop, midi):
            continue
        _, other = _slice(backing, start, stop)
        if not len(other) or np.isfinite(other).mean() >= .25:
            continue
        if neighbor is after:
            # A short approach must lead by step into an independently
            # sustained pitch. A weak scoop or a pair of misplaced syllables
            # does not establish a new note.
            landing = clock.get(after['id'])
            if (not landing or landing['midi'] != midi or landing.get('vowelFrom')
                    or abs(landing['startMs'] - a['endMs']) > 35 or stop - start > .22
                    or abs(target - midi) > 2):
                continue
            end = min(stop + .18, landing['endMs'] / 1000)
            contours = [_slice(tr, landing['startMs'] / 1000, end)[1] for tr in (mix, lead)]
            if any(len(p) < 10 or (abs(p - midi) <= .6).mean() < .65 for p in contours):
                continue
        edits[key] = target
    if not edits:
        return project
    def updated(row, key):
        return {**row, 'midi': edits[row[key]]} if row[key] in edits else row
    refined = {**part, 'notes': [updated(n, 'id') for n in notes]}
    audit.extend({**clock[key], 'newMidi': target} for key, target in edits.items())
    analysis = {**analysis, 'leadEventAnchors': {**anchors, 'notes': [updated(a, 'noteId') for a in anchors['notes']]},
                'transforms': [*analysis.get('transforms', []), f'总人声和偏主唱都在短字上换音，恢复了 {len(edits)} 处被写成同音的转折。']}
    return {**project, 'parts': [refined if v is part else v for v in project['parts']],
            'source': {**project['source'], 'analysis': analysis}}
