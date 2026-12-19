"""Preserve independent vocal attacks after choosing the monophonic foreground.

A separator estimates two signals, not two named singers. Either signal can
carry the tune. Count support only where the candidate, the actual recording
and (during a duet) the other voice agree on the *same* frames. Never copy
another section's notes to make up a missing line.
"""
from __future__ import annotations

from collections import Counter

import numpy as np

from .backing_spectrum import BASE, FPS, TOP
from .branch_score_review import VERSION as PAIR_VERSION
from .storage import read_json

VERSION = 'independent-vocals-1'
EPS = 1e-5


def _end(n):
    return n['start'] + n['duration']


def _overlaps(notes, start, end):
    return [n for n in notes if n['start'] < end-EPS and _end(n) > start+EPS]


def _anchors(notes, start, end):
    return [{k: n[k] for k in ('id', 'midi', 'start', 'duration', 'vocalDelivery') if k in n}
            for n in _overlaps(notes, start, end)]


def _sample(path, count):
    """FCPE at the spectral centres. Never interpolate across unvoiced gaps."""
    with np.load(path, allow_pickle=False) as data:
        times, f0, activation = (data[k] for k in ('time', 'f0', 'activation'))
    if (not len(times) or times.ndim != 1 or times.shape != f0.shape or f0.shape != activation.shape
            or not np.isfinite(times).all() or np.any(np.diff(times) <= 0)):
        raise ValueError('Invalid pitch clock')
    grid = np.arange(count)/FPS
    idx = np.clip(np.searchsorted(times, grid), 0, len(times)-1)
    idx -= (idx > 0) & (np.abs(times[idx]-grid) > np.abs(times[idx-1]-grid))
    voiced = (np.abs(times[idx]-grid) <= .015) & (activation[idx] >= .5) & (f0[idx] > 0)
    return np.where(voiced, 69+12*np.log2(np.maximum(1, f0[idx])/440), np.nan)


def _observe(n, side, lead, tracks, contours, floor, origin, beat):
    """Return a directly observed note, or the reason the observation cannot be used."""
    other = 'backing' if side == 'lead' else 'lead'
    pitch = n['midi']
    if n.get('vocalDelivery') == 'spoken' or not BASE <= pitch <= TOP:
        return None, 'unpitched'
    a, b = n['sourceStartMs']/1000, n['sourceEndMs']/1000
    # Allow a small notation/recording phase difference, but never extend a
    # brief sound into a sustained partner just because the score has space.
    start, end = origin+n['start']*beat, origin+_end(n)*beat
    if min(b, end)-max(a, start) < .4 * max(end-start, b-a) or end-start < .12:
        return None, 'timing'
    idx = np.arange(max(0, round(FPS*a)), min(len(contours[side]), round(FPS*b)))
    if len(idx) < 3:
        return None, 'brief'
    col = pitch - BASE
    branch = tracks[side][idx, col]
    spill = tracks[other][idx, col]
    backing = tracks['instrument'][idx, col] if 'instrument' in tracks else 0.
    body = np.minimum(tracks['vocals'][idx, col], tracks['original'][idx, col]*1.6)
    supported = ((np.abs(contours[side][idx]-pitch) <= .7)
                 & (branch >= floor) & (body >= np.maximum(.18*branch, floor*.6))
                 & (branch >= .32*spill) & (branch >= .3*backing))
    if supported.sum() < max(3, len(idx)*.32):
        return None, 'weak'
    paired = np.zeros(len(idx), bool)
    same = np.zeros(len(idx), bool)
    covered = _overlaps(lead, n['start'], _end(n))
    seconds = idx/FPS
    for m in covered:
        hot = (seconds >= origin+m['start']*beat) & (seconds < origin+_end(m)*beat)
        if not hot.any():
            continue
        # A spoken foreground can have a simultaneous sung response. Never
        # take a spoken syllable's saved pitch as evidence of that response.
        if m.get('vocalDelivery') == 'spoken':
            audible = tracks[other][idx].max(axis=1) >= floor
            paired |= hot & audible & (branch > 1.5*spill)
            continue
        p = m['midi']
        gap = abs(pitch-p)
        if gap <= 1:
            same |= hot
            continue
        if not BASE <= p <= TOP:
            continue
        partner = tracks[other][idx, p-BASE]
        carried = (partner >= floor) & (tracks['vocals'][idx, p-BASE] >= floor*.5)
        distinct = ((np.abs(contours[other][idx]-p) <= .85)
                    | ((partner >= floor*3) & (partner > tracks[side][idx, p-BASE]*1.8)))
        if gap in (12, 19, 24, 28, 31):
            # A doubled harmonic or octave error follows the same envelope.
            # Require a separate attack or release AND branch-selective f0.
            if abs(n['start']-m['start']) < .12 and abs(_end(n)-_end(m)) < .12:
                continue
            distinct = ((np.abs(contours[other][idx]-p) <= .65) & (branch > 1.6*spill)
                        & (partner > 1.6*tracks[side][idx, p-BASE]))
        paired |= hot & carried & distinct
    simultaneous = int((supported & paired).sum())
    if (same & supported).sum() > .32*supported.sum():
        return None, 'doubling'
    if covered and simultaneous < max(2, len(idx)*.17):
        return None, 'ambiguous'
    if not covered and (side == 'lead' or np.median(branch) <= np.median(spill)):
        return None, 'foreground-gap'
    result = {k: n[k] for k in ('id', 'start', 'duration', 'midi', 'sourceStartMs', 'sourceEndMs')}
    return {**result, 'supportFrames': int(supported.sum()), 'pairedFrames': simultaneous}, None


def _role(group, lead):
    start, end = group[0]['start'], _end(group[-1])
    active = _overlaps(lead, start, end)
    paired = sum(n['pairedFrames'] for n in group)
    support = sum(n['supportFrames'] for n in group)
    if not paired:
        # One isolated fragment in a gap may be a breath or a missed
        # foreground attack. Do not let it become a second solo.
        if len(group) >= 2 and support >= .24*FPS and not active:
            return 'response'
        return None
    if len(group) == 1 and (paired < .20*FPS or paired < .4*support):
        return None
    independent = any(m.get('vocalDelivery') == 'spoken' for m in active)
    for n in group:
        across = _overlaps(active, n['start'], _end(n))
        if n['pairedFrames'] and (len(across) > 1 or not any(abs(n['start']-m['start']) < .12 for m in across)
                                   or any(abs(n['midi']-m['midi']) == 12 for m in across)):
            independent = True
    # Synchronous parallel thirds belong with the sections. A different
    # rhythm, a held countervoice or a late octave entrance can be a duet.
    return 'duet' if independent and paired >= .20*FPS else 'harmony'


def _pads(registers, melody, backing, pair):
    """The independently observed part of a pad, not a transposed lead.
    Retain the guide identity even if its printed note began earlier."""
    from .vocal_registers import VERSION as register_version
    if not registers or registers.get('version') != register_version:
        return []
    raw = {n['id']: n for n in pair['backing']}
    result = []
    for span in registers['pairs']:
        guide = span['guide']
        a, b = guide['start'], _end(guide)
        other = raw.get(guide['id'])
        if (not other or span['support'] != other['midi'] or other.get('vocalDelivery') == 'spoken'
                or a < other['start']-EPS or b > _end(other)+EPS or abs(span['main']-span['support']) != 12):
            continue
        anchors = _anchors(melody, a, b)
        if (not anchors or any(n['id'] not in span['anchors'] or n['midi'] != span['main']
                               or n.get('vocalDelivery') == 'spoken' for n in anchors)):
            continue
        note = dict(**guide, midi=span['support'], supportFrames=span['supportFrames'],
                    pairedFrames=span['pairedFrames'], sourceStartMs=max(other['sourceStartMs'], round(1000*span['start'])),
                    sourceEndMs=min(other['sourceEndMs'], round(1000*span['end'])))
        result.append(dict(kind='duet', branch='backing', notes=[note], anchors=anchors,
                           register=dict(main=span['main'], distinctFrames=span['distinctFrames']),
                           backingAnchors=_anchors(backing, a, b)))
    return result


def decode(project, pair, tracks, contours, check=lambda: None, *, registers=None):
    grid = project['source']['analysis']['rhythm']
    origin, beat = grid['offsetSeconds'], 60/grid['bpm']
    lead, = [p for p in project['parts'] if p['role'] == 'lead']
    backing, = [p for p in project['parts'] if p['id'] == 'harmony-backing']
    melody = sorted((n for n in lead['notes'] if n.get('midi') is not None and n.get('velocity', 1) > 0),
                    key=lambda n: n['start'])
    floor = max(.15, float(np.percentile(tracks['vocals'].max(axis=1), 82))*.022)
    phrases = _pads(registers, melody, backing['notes'], pair)
    reserved = {p['notes'][0]['id'] for p in phrases}
    withheld = Counter()
    for side in ('lead', 'backing'):
        group = []

        def finish():
            if not group:
                return
            start, end = group[0]['start'], _end(group[-1])
            role = _role(group, melody)
            if role:
                phrases.append(dict(kind=role, branch=side, notes=list(group),
                                    anchors=_anchors(melody, start, end),
                                    backingAnchors=_anchors(backing['notes'], start, end)))
            else:
                withheld['fragment'] += len(group)
            group.clear()

        for i, n in enumerate(pair[side]):
            if i % 64 == 0:
                check()
            if n['id'] in reserved:
                finish()
                continue
            note, reason = _observe(n, side, melody, tracks, contours, floor, origin, beat)
            if reason:
                withheld[reason] += 1
                finish()
                continue
            if group:
                gap = (note['start']-_end(group[-1]))*beat
                if (gap > .32 or gap < -EPS or abs(note['midi']-group[-1]['midi']) > 9
                        or (_end(note)-group[0]['start'])*beat > 6):
                    finish()
            group.append(note)
        finish()
    phrases.sort(key=lambda p: p['notes'][0]['start'])
    return dict(version=VERSION, partId=lead['id'], backingPartId=backing['id'],
                bpm=grid['bpm'], offsetSeconds=origin, phrases=phrases, withheld=dict(withheld))


def analyze(directory, project, tracks, check):
    """Reuse the verified pair generated inside the current analysis job."""
    pair = read_json(directory/'branch-scores/result.json')
    info = project['source']['analysis']
    grid = info['rhythm']
    if (pair['version'] != PAIR_VERSION or pair['status'] != 'ready'
            or info['quality'].get('foregroundStatus') != 'measured'
            or pair['bpm'] != grid['bpm'] or pair['offsetSeconds'] != grid['offsetSeconds']
            or pair['timeSignature'] != project['timeSignature'] or pair['steps'] != 8
            or pair['uploadSha256'] != read_json(directory/'request.json')['uploadSha256']):
        raise ValueError('Vocal evidence does not match the current recording and beat grid')
    count = len(tracks['vocals'])
    contours = {side: _sample(directory / folder / 'vocals-fcpe.npz', count)
                for side, folder in [('lead', 'branch-scores'), ('backing', 'backing')]}
    registers = None
    if info['quality'].get('stereoRegisterVersion'):
        register_report = read_json(directory/'quality-evidence.json')['foregroundPath']
        registers = register_report.get('stereoRegisters')
    return decode(project, pair, tracks, contours, check, registers=registers)
