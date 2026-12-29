"""Preserve independent vocal attacks after choosing the monophonic foreground.

A separator estimates two signals, not two named singers. Either signal can
carry the tune. Count support only where the candidate, the actual recording
and (during a duet) the other voice agree on the *same* frames. Never copy
another section's notes to make up a missing line.
"""
from __future__ import annotations

from collections import Counter

import numpy as np
import soundfile as sf

from .backing_spectrum import BASE, FPS, TOP, pitch_at
from .branch_score_review import VERSION as PAIR_VERSION
from .storage import read_json
from .upper_turns import stacked_turns, upper_turns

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
        return pitch_at(data, np.arange(count)/FPS)


def _frames(start, stop, count):
    """Spectral centres in [start, stop), so a boundary belongs to one attack."""
    first, last = (int(np.ceil(t*FPS-EPS)) for t in (start, stop))
    return np.arange(max(0, first), min(count, last))


def _moving_partner(idx, contours, tracks, floor, pitch, branch, spill, candidate):
    """Follow the moving voice during a bend or speech, without using a saved pitch."""
    voice = contours['lead'][idx]
    distance = abs(voice-pitch)
    bins = np.rint(np.where(np.isfinite(voice), voice, BASE)).clip(BASE, TOP).astype(int)-BASE
    level = tracks['lead'][idx, bins]
    heard = ((distance > 1.5) & (distance < 11) & (voice >= BASE) & (voice <= TOP)
             & (level >= floor) & (level > 1.6*tracks['backing'][idx, bins]) & (branch > 1.6*spill)
             & (tracks['vocals'][idx, bins] >= .5*floor) & (tracks['original'][idx, bins] >= .4*floor))
    if 'instrument' in tracks:
        heard &= level >= .3*tracks['instrument'][idx, bins]
    together = candidate & heard
    # A scattered set of pitch estimates is insufficient, even with two
    # energetic stems. Count only frames in a contiguous simultaneous run.
    run = together[:-2] & together[1:-1] & together[2:]
    return np.pad(run, (0, 2)) | np.pad(run, (1, 1)) | np.pad(run, (2, 0))


def _spoken_pickup(n, following, melody, tracks, contours, floor, origin, beat):
    """Check a brief untracked entrance just before a verified repeated pitch.

    The next attack corroborates the register only. Its F0 and support
    frames must not count towards the earlier note, even on the boundary.
    """
    pitch = n['midi']
    if (pitch != following['midi'] or pitch+12 > TOP or following['pairedFrames'] < 3
            or abs(_end(n)-following['start']) > EPS or n['duration']*beat > .32
            or not 0 <= following['sourceStartMs']-n['sourceEndMs'] <= 40):
        return
    a, b = n['start'], _end(n)
    words = _overlaps(melody, a, b)
    if (not words or any(w.get('vocalDelivery') != 'spoken' or w.get('origin') != 'transcribed' for w in words)
            or words[0]['start'] > a+EPS or _end(words[-1]) < b-EPS):
        return
    start = max(origin+a*beat, n['sourceStartMs']/1000)
    stop = min(origin+b*beat, n['sourceEndMs']/1000)
    idx = _frames(start, stop, len(contours['backing']))
    if len(idx) < 3 or np.isfinite(contours['backing'][idx]).any():
        return
    col = pitch-BASE
    branch, spill = tracks['backing'][idx, col], tracks['lead'][idx, col]
    clear = (branch >= 2*floor) & (branch > 2*spill)
    for role in ('backing', 'vocals', 'original'):
        clear &= (tracks[role][idx, col] >= floor) & (tracks[role][idx, col+12] >= floor)
    if 'instrument' in tracks:
        clear &= branch > tracks['instrument'][idx, col]
    paired = _moving_partner(idx, contours, tracks, floor, pitch, branch, spill, clear)
    if paired.sum() < max(3, .6*len(idx)) or not paired[:2].any():
        return
    return {**{k: n[k] for k in ('id', 'start', 'duration', 'midi', 'sourceStartMs', 'sourceEndMs')},
            'supportFrames': int(clear.sum()), 'pairedFrames': int(paired.sum())}


def _observe(n, side, lead, tracks, contours, floor, origin, beat, *, refrain=frozenset(), bends=frozenset()):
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
    idx = _frames(a, b, len(contours[side]))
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
    paired = np.zeros(len(idx), bool)
    separate = np.zeros(len(idx), bool)
    tracked = False
    same = np.zeros(len(idx), bool)
    covered = _overlaps(lead, n['start'], _end(n))
    recurrent = side == 'lead' and covered and all(m['id'] in refrain for m in covered)
    if supported.sum() < 3 or (not recurrent and supported.sum() < len(idx)*.32):
        return None, 'weak'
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
        if side == 'backing' and m['id'] in bends and 1 < gap < 11:
            paired |= _moving_partner(idx, contours, tracks, floor, pitch, branch, spill, hot & supported)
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
        elif recurrent:
            separate |= hot & carried & distinct & supported
            tracked |= bool(np.any(hot & carried & supported & (np.abs(contours[other][idx]-p) <= .85)))
        paired |= hot & carried & distinct
    simultaneous = int((supported & paired).sum())
    if (same & supported).sum() > .32*supported.sum():
        return None, 'doubling'
    # Consonants in repeated words can take up most of a gate. Assess
    # simultaneous support over voiced frames if the entrance is independently
    # verified. The same octave, spectral and spill tests still apply.
    required = max(2, supported.sum()*.25) if recurrent else max(2, len(idx)*.17)
    result = {k: n[k] for k in ('id', 'start', 'duration', 'midi', 'sourceStartMs', 'sourceEndMs')}
    if covered and simultaneous < required:
        # A response can sound most clearly between two sung syllables.
        # Defer it for a direct neighbour check. Never count it as overlap.
        exposed = supported & ~np.isfinite(contours[other][idx]) & (branch > 2*spill)
        exposed &= branch > .5*tracks['vocals'][idx].max(axis=1)
        if not recurrent or not np.any(exposed[:-2] & exposed[1:-1] & exposed[2:]):
            return None, 'ambiguous'
        simultaneous = 0
        result['_exposed'] = True
    elif tracked and separate.sum() >= 3:
        result['_independent'] = True
    if not covered and (side == 'lead' or np.median(branch) <= np.median(spill)):
        return None, 'foreground-gap'
    return {**result, 'supportFrames': int(supported.sum()), 'pairedFrames': simultaneous}, None


def _answer_groups(group, withheld):
    """A single exposed reattack may follow or precede a verified pitch.
    Keep separate receipts for a pitched entrance and a simultaneous one.
    Check the raw clock too: snapping must not bridge an actual rest."""
    run = []
    for i, n in enumerate(group):
        if n.get('_exposed') and not any(
                other.get('_independent') and other['midi'] == n['midi']
                and max(n['sourceStartMs'], other['sourceStartMs'])
                - min(n['sourceEndMs'], other['sourceEndMs']) <= 320
                for other in group[max(i-1, 0):i+2]):
            withheld['unconfirmed-answer'] += 1
            if run:
                yield run
                run = []
            continue
        run.append(n)
    if run:
        yield run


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
    # Earlier sealed evidence uses the same per-note anchors. Reopening
    # that analysis should not silently erase its recorded backing line.
    if not registers or registers.get('version') not in (
            register_version, 'stereo-registers-6', 'stereo-registers-5', 'stereo-registers-4', 'stereo-registers-3', 'stereo-registers-2'):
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


def _trace(heard, continuous, centred, turns):
    """A lead stem can lose energy for less than one spectral window.
    Require direct witnesses on both sides, uninterrupted pitch support
    in the recording and vocals, and no sustained turn by either singer.
    Masked samples do not become new votes for the note."""
    trace = heard.copy()
    hits = np.flatnonzero(heard)
    gaps = np.diff(hits)
    for k in np.flatnonzero((gaps > 1) & (gaps <= 4)):
        gap = slice(hits[k]+1, hits[k+1])
        if continuous[gap].all() and centred[gap].any() and np.count_nonzero(~centred[gap]) <= 1:
            trace[gap] = True
    for i, j in turns:
        if 0 < i < j < len(heard) and heard[i-1] and heard[j] and continuous[i:j].all():
            trace[i:j] = True
    return trace


def _edges(span, src, anchor, heard, continuous, centred, origin, beat):
    """Trace from the core only through both independently voiced tracks.
    Stop at a breath, another word or a change of register. Quantize
    inwards so the score cannot lead an observed entrance."""
    lo, hi = span['within']
    left = max(lo, src['sourceStartMs']/1000, origin+max(src['start'], anchor['start'])*beat)
    right = min(hi, src['sourceEndMs']/1000, origin+min(_end(src), _end(anchor))*beat)
    # A witness from an adjacent word must never close a gap at this edge.
    local = heard.copy()
    local[:max(0, int(np.ceil(left*FPS-EPS)))] = False
    local[max(0, int(np.ceil(right*FPS-EPS))):] = False
    trace = _trace(local, continuous, centred, span.get('turns', ()))
    t, u = span['start'], span['end']
    a, b = span['guide']['start'], _end(span['guide'])
    i, j = int(np.ceil(t*FPS-EPS)), int(np.ceil(u*FPS-EPS))
    if i < len(trace) and trace[i]:
        while i > 0 and trace[i-1]:
            i -= 1
        first = np.ceil((i/FPS-origin)*4/beat-EPS)/4
        if first <= a-.25+EPS:
            t, a = i/FPS, float(first)
    if 0 < j <= len(trace) and trace[j-1]:
        while j < len(trace) and j+1 <= right*FPS+EPS and trace[j]:
            j += 1
        last = np.floor((j/FPS-origin)*4/beat+EPS)/4
        if last >= b+.25-EPS:
            u, b = j/FPS, float(last)
    return t, u, dict(span['guide'], start=a, duration=b-a)


def _holds(registers, melody, backing, pair, contours, tracks, floor, origin, beat):
    """A moving response may win the monophonic transcription. A sustained
    lead is a *separate* event only if both measured fundamentals coexist
    in the isolated signals and the original also contains them."""
    from .vocal_registers import VERSION as register_version
    if not registers or registers.get('version') not in (register_version, 'stereo-registers-6', 'stereo-registers-5', 'stereo-registers-4'):
        return []
    candidates = {}
    raw = {n['id']: n for n in pair['backing']}
    for span in registers.get('holds', []):
        guide, p, q = span['guide'], span['main'], span['support']
        n = raw.get(guide['id'])
        t, u = span['start'], span['end']
        a, b = guide['start'], _end(guide)
        if (not n or n['midi'] != q or n.get('vocalDelivery') == 'spoken'
                or not (BASE <= p <= TOP and BASE <= q <= TOP and abs(p-q) == 12)
                or n['sourceStartMs'] > 1000*t+EPS or n['sourceEndMs'] < 1000*u-EPS):
            continue
        anchors = _anchors(melody, a, b)
        guide_anchors = _anchors(backing, a, b)
        if (not anchors or [m['id'] for m in anchors] != span['anchors']
                or any(m.get('vocalDelivery') == 'spoken' or abs(m['midi']-p) <= 1 for m in anchors)
                or not any(m['id'] == n['id'] and m['midi'] == q and m['start'] <= a+EPS and _end(m) >= b-EPS
                           for m in guide_anchors)):
            continue
        sl = slice(max(0, int(np.ceil(t*FPS-EPS))), int(np.ceil(u*FPS-EPS)))
        centred = np.abs(contours['lead']-p) <= .55
        continuous = (np.abs(contours['backing']-q) <= .55) & (tracks['backing'][:, q-BASE] >= floor)
        for pitch in (p, q):
            for k in ('vocals', 'original'):
                continuous &= tracks[k][:, pitch-BASE] >= floor
        heard = continuous & centred & (tracks['lead'][:, p-BASE] >= floor)
        count = int(heard[sl].sum())
        if count < max(.2*FPS, .15*len(heard[sl])):
            continue
        if 'within' in span and len(anchors) == 1 and anchors[0]['midi'] == q:
            first, last, proposed = _edges(span, n, anchors[0], heard, continuous, centred, origin, beat)
            a, b = proposed['start'], _end(proposed)
            if _anchors(melody, a, b) == anchors and _anchors(backing, a, b) == guide_anchors:
                t, u, guide = first, last, proposed
                count = int(heard[int(np.ceil(t*FPS-EPS)):int(np.ceil(u*FPS-EPS))].sum())
        # One onset per guide. Never connect through an unverified gap.
        if n['id'] in candidates and candidates[n['id']][0] >= count:
            continue
        note = dict(**{**guide, 'id': 'stereo-'+n['id']}, midi=p, supportFrames=span['supportFrames'],
                    pairedFrames=span['pairedFrames'], sourceStartMs=round(1000*t), sourceEndMs=round(1000*u))
        candidates[n['id']] = count, dict(kind='duet', branch='stereo', notes=[note], anchors=anchors,
            backingAnchors=guide_anchors, register=dict(main=p, guideId=n['id'], contourFrames=count,
                                                       distinctFrames=span['distinctFrames']))
    return [r for _, r in candidates.values()]


def _shared_holds(directory, melody, backing, raw, phrases, tracks, contour, floor, origin, beat, check):
    """A second reading of a long guide cannot displace a trusted line."""
    from . import vocal_blend
    from .vocal_registers import _plain

    occupied = [n for p in phrases for n in p['notes']]
    linked = {n.get(k) for n in melody+backing for k in ('tieTo', 'slurTo')}
    guides = {n['id']: n for n in backing if _plain(n, linked)}
    candidates = [n for n in raw if n['duration']*beat >= 1 and n['id'] in guides
                  and n.get('vocalDelivery') != 'spoken'
                  and all(n[k] == guides[n['id']][k] for k in ('midi', 'start', 'duration'))
                  and not _overlaps(occupied, n['start'], _end(n))]
    clock_path = directory/'game/score-evidence.json'
    if not candidates:
        return
    clock = {row['noteId']: row for row in read_json(clock_path)['details']['timing']
             if isinstance(row, dict) and row.get('fallback') is False}
    for note, register in vocal_blend.measure(directory, candidates, tracks, contour, floor, origin, beat, check):
        a, b = note['start'], _end(note)
        t, u = origin+a*beat, origin+b*beat
        guide = guides[register['guideId']]
        active = _overlaps(melody, a, b)
        if (not any(n['midi'] == guide['midi'] for n in active) or _overlaps(backing, a, b) != [guide]
                or any(not _plain(n, linked) or abs(n['midi']-note['midi']) <= 1 or n['id'] not in clock
                       or clock[n['id']]['sourceStartSeconds'] >= u or clock[n['id']]['sourceEndSeconds'] <= t
                       for n in active)):
            continue
        yield dict(kind='duet', branch='stereo', notes=[note], anchors=_anchors(active, a, b),
                   backingAnchors=_anchors([guide], a, b), register=register)


def _repeated(melody, switches):
    """Trust the reallocated role only while every selected event still matches."""
    from .refrain import OVERLAP_VERSION
    index = {n['id']: n for n in melody}
    live = set()
    for row in switches:
        if row.get('method') != OVERLAP_VERSION:
            continue
        events = row['events']
        for event in events:
            n = index.get(event['noteId'])
            if (not n or n.get('origin') != 'transcribed' or n.get('lyric')
                    or n.get('vocalDelivery') == 'spoken' or n['midi'] != event['midi']
                    or n['start'] != event['startBeat'] or abs(_end(n)-event['endBeat']) > EPS):
                break
        else:
            live.update(e['noteId'] for e in events)
    return live


def _joint_attacks(phrases, onsets, guides, melody, backing, tracks, contours, floor, origin, beat):
    """The first separable stereo window need not be the first consonant.

    Only revisit a certified pair within one sustained word. Require both
    pitches in the recording, the original guide's measured onset and a
    continuing f0 on the partner branch. Keep the stereo vote counts intact.
    """
    for layer in phrases:
        n = layer['notes'][0]
        lead = next((m for m in layer['anchors'] if m['id'] in onsets), None)
        guide = guides.get(layer['register'].get('guideId', n['id']))
        if (not lead or not guide or guide['start'] != lead['start'] or lead['duration']*beat < 1.
                or not 0 < n['start']-lead['start'] <= 1.5 or _end(n) > _end(guide)+EPS):
            continue
        a = lead['start']
        time = origin+a*beat
        if (not 0 <= time or abs(guide['sourceStartMs']/1000-time) > beat/4
                or abs(onsets[lead['id']]-guide['sourceStartMs']/1000) > .10
                or _anchors(melody, a, _end(n)) != layer['anchors']
                or _anchors(backing, a, _end(n)) != layer['backingAnchors']):
            continue
        side = 'backing' if layer['branch'] == 'backing' else 'lead'
        sl = _frames(time, origin+n['start']*beat, len(contours[side]))
        tone = n['midi']
        seen = abs(contours[side][sl]-tone) <= .7
        if len(seen) < 2:
            continue
        for pitch in (tone, lead['midi']):
            for track in ('vocals', 'original'):
                seen &= tracks[track][sl, pitch-BASE] >= floor
        seen &= tracks[side][sl, tone-BASE] >= floor
        if (seen.mean() < .60 or not seen[:3].any() or not seen[-4:].any()
                or np.diff(np.flatnonzero(seen)).max(initial=0) > 4):
            continue
        n.update(start=a, duration=_end(n)-a, sourceStartMs=max(round(time*1000), guide['sourceStartMs']))


def _octave_edges(directory, phrases, clock, guides, melody, backing, tracks, contours, floor, origin, beat, check):
    """Locate an attack or release obscured by separation, within one word.

    Do not infer a new pair or count the extra frames as stereo votes. The
    monophonic guide, the foreground clock and both score parts bound the
    search. A moving reply must not lengthen an accompanying pad.
    """
    from .vocal_blend import supports_edge
    from .vocal_registers import _plain

    pairs = [p for p in phrases if p.get('register') and p['anchors'] and p['anchors'][0]['id'] in clock]
    if not pairs:
        return
    contour, mixed = contours['backing'], contours['mixed']
    linked = {n.get(k) for n in melody+backing for k in ('tieTo', 'slurTo')}
    plain = {n['id'] for n in melody+backing if _plain(n, linked)}
    with sf.SoundFile(directory/'stem-vocals.wav') as voice, sf.SoundFile(directory/'analysis.wav') as mix:
        for layer in pairs:
            n, = layer['notes']
            lead = layer['anchors'][0]
            row = clock[lead['id']]
            register = layer['register']
            guide = guides.get(register.get('guideId', n['id']))
            if (not guide or lead['id'] not in plain or guide['id'] not in plain or len(layer['backingAnchors']) != 1
                    or row.get('fallback') is not False or row.get('wordId') or row.get('consonantGapCandidate')
                    or lead['duration']*beat < 1 or n['duration']*beat < .5
                    or any(guide[k] != layer['backingAnchors'][0][k] for k in ('id', 'start', 'duration', 'midi'))):
                continue

            def confirmed(start, stop):
                frames = _frames(start, stop, len(contour))
                return supports_edge((voice, mix), frames, register['main'], guide['midi'], tracks,
                                     floor, contour, mixed, check)

            a, b = n['start'], _end(n)
            at = origin+lead['start']*beat
            attack = guide['sourceStartMs']/1000
            if (0 < a-lead['start'] <= 1.5 and guide['start'] == lead['start'] and at >= 0
                    and at-beat/4 <= attack <= at+EPS and abs(row['sourceStartSeconds']-attack) <= .10
                    and _anchors(melody, lead['start'], b) == layer['anchors']
                    and _anchors(backing, lead['start'], b) == layer['backingAnchors']
                    and confirmed(at, origin+a*beat)):
                a = lead['start']
                n.update(start=a, duration=b-a, sourceStartMs=round(1000*at))
            if layer['branch'] != 'backing' or len(layer['anchors']) != 1:
                continue
            stop = min(_end(lead), _end(guide), (row['sourceEndSeconds']-origin)/beat,
                       (guide['sourceEndMs']/1000-origin)/beat)
            last = np.floor(4*stop+EPS)/4
            # A release can fade inside the last subdivision. Never round a
            # weak endpoint outwards or concatenate fragments across a rest.
            for finish in (float(last), float(last)-.25):
                if (finish >= b+.5 and _anchors(melody, a, finish) == layer['anchors']
                        and _anchors(backing, a, finish) == layer['backingAnchors']
                        and confirmed(n['sourceEndMs']/1000, origin+finish*beat)):
                    n.update(duration=finish-a, sourceEndMs=round(1000*(origin+finish*beat)))
                    break


def decode(project, pair, tracks, contours, check=lambda: None, *, registers=None, directory=None, switches=(),
           sustain_onsets=None, sustain_clock=None, bends=frozenset()):
    grid = project['source']['analysis']['rhythm']
    origin, beat = grid['offsetSeconds'], 60/grid['bpm']
    lead, = [p for p in project['parts'] if p['role'] == 'lead']
    backing, = [p for p in project['parts'] if p['id'] == 'harmony-backing']
    melody = sorted((n for n in lead['notes'] if n.get('midi') is not None and n.get('velocity', 1) > 0),
                    key=lambda n: n['start'])
    floor = max(.15, float(np.percentile(tracks['vocals'].max(axis=1), 82))*.022)
    refrain = _repeated(melody, switches)
    phrases = _pads(registers, melody, backing['notes'], pair)
    reserved = {p['notes'][0]['id'] for p in phrases}
    held = _holds(registers, melody, backing['notes'], pair, contours, tracks, floor, origin, beat)
    reserved.update(p['register']['guideId'] for p in held)
    phrases.extend(held)
    if sustain_onsets:
        _joint_attacks(phrases, sustain_onsets, {n['id']: n for n in pair['backing']}, melody, backing['notes'],
                       tracks, contours, floor, origin, beat)
    withheld = Counter()
    for side in ('lead', 'backing'):
        group = []
        pending = None

        def emit(group):
            start, end = group[0]['start'], _end(group[-1])
            role = _role(group, melody)
            if role == 'harmony' and side == 'lead' and len(group) > 1:
                active = _overlaps(melody, start, end)
                # Synchronized entries can be independent lines. The exposed
                # restatement tells us which singer has the persistent tune.
                if (active and all(n['id'] in refrain for n in active)
                        and (sum(n['pairedFrames'] for n in group) >= .20*FPS
                             or any(n.get('_exposed') for n in group))):
                    role = 'duet'
            if role:
                for note in group:
                    note.pop('_exposed', None)
                    note.pop('_independent', None)
                phrases.append(dict(kind=role, branch=side, notes=list(group),
                                    anchors=_anchors(melody, start, end),
                                    backingAnchors=_anchors(backing['notes'], start, end)))
            else:
                withheld['fragment'] += len(group)

        def finish():
            for run in _answer_groups(group, withheld):
                emit(run)
            group.clear()

        for i, n in enumerate(pair[side]):
            prior, pending = pending, None
            if i % 64 == 0:
                check()
            if n['id'] in reserved:
                finish()
                continue
            note, reason = _observe(n, side, melody, tracks, contours, floor, origin, beat,
                                    refrain=refrain, bends=bends)
            if reason:
                withheld[reason] += 1
                if side == 'backing' and reason == 'weak':
                    pending = n
                finish()
                continue
            if prior:
                pickup = _spoken_pickup(prior, note, melody, tracks, contours, floor, origin, beat)
                if pickup:
                    group.append(pickup)
                    withheld['weak'] -= 1
            if group:
                gap = (note['start']-_end(group[-1]))*beat
                if (gap > .32 or gap < -EPS or abs(note['midi']-group[-1]['midi']) > 9
                        or (_end(note)-group[0]['start'])*beat > 6):
                    finish()
            group.append(note)
        finish()
    from .vocal_registers import VERSION as register_version
    if directory is not None and registers and registers.get('version') in (register_version, 'stereo-registers-6'):
        # An old or partially archived job can lack the stereo files or
        # detailed attack clock. Preserve the independently measured lines.
        try:
            held = list(_shared_holds(directory, melody, backing['notes'], pair['backing'], phrases,
                                      tracks, contours['backing'], floor, origin, beat, check))
        except (OSError, sf.SoundFileError, ValueError, TypeError, KeyError):
            withheld['shared-unavailable'] += 1
        else:
            phrases.extend(held)
        if sustain_clock and 'mixed' in contours:
            try:
                _octave_edges(directory, phrases, sustain_clock, {n['id']: n for n in pair['backing']},
                              melody, backing['notes'], tracks, contours, floor, origin, beat, check)
            except (OSError, sf.SoundFileError, ValueError, TypeError, KeyError):
                withheld['octave-edges-unavailable'] += 1
    syllables = project['source']['analysis'].get('quality', {}).get('syllableVersion')
    if directory is not None and syllables:
        from .vocal_counterpoint import contrary_runs, joint_contours
        try:
            curves = joint_contours(directory, len(tracks['vocals']))
        except (OSError, ValueError, KeyError, TypeError):
            withheld['paired-unavailable'] += 1
        else:
            for line in contrary_runs(melody, pair, tracks, curves, floor, origin, beat, check):
                a, b = line[0]['start'], _end(line[-1])
                # Never spend one recording attack on two additional singers.
                if any(_overlaps(p['notes'], a, b) for p in phrases):
                    continue
                phrases.append(dict(kind='duet', branch='paired', notes=line,
                                    anchors=_anchors(melody, a, b),
                                    backingAnchors=_anchors(backing['notes'], a, b)))
    # The mixed decode may have followed the ad lib and stopped a held
    # lead too soon. Keep its measured clocks, only over the unchanged
    # sustained vowel. Do not double an attack already assigned here.
    pickups = registers.get('pickups', []) if registers and registers.get('version') == register_version else []
    for pickup in pickups:
        line = pickup.get('notes')
        if not line:
            continue
        a, b = line[0]['start'], _end(line[-1])
        if (_overlaps(melody, a, b) == [pickup.get('held')]
                and pickup['held']['start'] < a < b <= _end(pickup['held']) + EPS
                and not any(_overlaps(p['notes'], a, b) for p in phrases)):
            phrases.append(dict(kind='duet', branch='lead', notes=line,
                                anchors=_anchors(melody, a, b), backingAnchors=_anchors(backing['notes'], a, b)))
    phrases.sort(key=lambda p: p['notes'][0]['start'])
    result = dict(version=VERSION, partId=lead['id'], backingPartId=backing['id'],
                  bpm=grid['bpm'], offsetSeconds=origin, phrases=phrases)
    if syllables:
        turns = []
        for line in upper_turns(melody, pair['lead'], tracks, contours, origin, beat, floor, check):
            a, b = line[0]['start'], _end(line[-1])
            turns.append(dict(notes=line, anchors=_anchors(melody, a, b),
                              backingAnchors=_anchors(backing['notes'], a, b)))
        if turns:
            result['upperTurns'] = turns
        from .backing_phrases import _scale
        stacked = []
        for line in stacked_turns(melody, tracks, origin, beat, floor, _scale(project.get('key', '')), check):
            a, b = line[0]['start'], _end(line[-1])
            stacked.append(dict(notes=line, anchors=_anchors(melody, a, b),
                                backingAnchors=_anchors(backing['notes'], a, b)))
        if stacked:
            result['stackedTurns'] = stacked
    result['withheld'] = dict(+withheld)
    return result


def _sustain_clock(timing, changes, registers, melody, grid):
    """Only a still-current word can corroborate a neighbouring octave."""
    beat, origin = 60/grid['bpm'], grid['offsetSeconds']
    ids = {e['noteId']: e for e in changes if e['reason'] == 'sustain'}
    octaves = {e['noteId']: (e['before'], e['after']) for e in (registers or {}).get('changes', [])}
    words = {n['id']: n for n in melody}
    current = {}
    if len(words) != len(melody) or len({r['noteId'] for r in timing}) != len(timing):
        return current
    for r in timing:
        key = r['noteId']
        e, n = ids.get(key), words.get(key)
        if (not e or not n or n.get('origin') != 'transcribed' or n.get('vocalDelivery') or n.get('lyric')
                or (n['start'], _end(n)) != (e['startBeat'], e['endBeat'])
                or (e['midi'] != n['midi'] and octaves.get(key) != (e['midi'], n['midi']))
                or r.get('onsetEvidence') not in ('original', 'decoder') or not r.get('sourceIds')
                or r.get('fallback') is not False or r.get('wordId') or r.get('consonantGapCandidate')
                or not 0 <= r['sourceStartSeconds'] < r['sourceEndSeconds'] < float('inf')
                or not abs(r['scoreStartSeconds']-origin-beat*n['start']) <= .001
                or not abs(r['scoreEndSeconds']-origin-beat*_end(n)) <= .001):
            continue
        current[key] = r
    return current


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
    registers, switches, sustained, bends = None, (), {}, set()
    if info['quality'].get('stereoRegisterVersion') or info['quality'].get('leadRecoveredPhrases'):
        register_report = read_json(directory/'quality-evidence.json')['foregroundPath']
        if info['quality'].get('stereoRegisterVersion'):
            registers = register_report.get('stereoRegisters')
        switches = register_report.get('refrainSwitches', ())
        if info['quality'].get('syllableVersion'):
            syllables = register_report.get('syllables', {})
            changes = syllables.get('changes', [])
            turns = {e['noteId']: e for e in changes if e['reason'] == 'bent-release'}
            timing = read_json(directory/'game/score-evidence.json')['details']['timing']
            for part in project['parts']:
                if part['role'] != 'lead':
                    continue
                sustained = _sustain_clock(timing, changes, registers, part['notes'], grid)
                for n in part['notes']:
                    e = turns.get(n['id'])
                    if (e and n.get('origin') == 'transcribed' and not n.get('vocalDelivery')
                            and (n['midi'], n['start'], _end(n)) == (e['midi'], e['startBeat'], e['endBeat'])):
                        bends.add(n['id'])
            if sustained and syllables.get('mixedContourSha256'):
                from .lead_phrase_review import mixed_vocal_contour
                from .vocal_grid import contour_digest
                mixed = mixed_vocal_contour(directory)
                try:
                    if mixed and contour_digest(mixed) == syllables['mixedContourSha256']:
                        contours['mixed'] = pitch_at(mixed, np.arange(count)/FPS)
                except (ValueError, TypeError):
                    pass  # A malformed optional contour cannot erase the measured layer.
    onsets = {key: row['sourceStartSeconds'] for key, row in sustained.items()}
    return decode(project, pair, tracks, contours, check, registers=registers, directory=directory,
                  switches=switches, sustain_onsets=onsets, sustain_clock=sustained, bends=bends)
