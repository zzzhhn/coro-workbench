"""Conservative edits to a newly decoded recording, before it becomes a score."""
from collections import Counter
from contextlib import ExitStack
from zipfile import BadZipFile

import numpy as np
import soundfile as sf
from scipy import signal

from .vocal_plateau import _slice, _track


def _clip(stream, time, span):
    i, size = round(time * stream.samplerate), round(span * stream.samplerate)
    if i < 0 or i + size > len(stream):
        raise ValueError('Incomplete source clip')
    stream.seek(i)
    x = stream.read(size, always_2d=True).mean(axis=1)
    return signal.sosfilt(signal.butter(3, 300, 'highpass', fs=stream.samplerate, output='sos'), x)


def _copy_evidence(mix, lead, first, second, seed):
    # Correlate the broadband waveform, not just the envelope or the detected F0.
    # Use score spacing to predict delay, with only a small allowance for jitter.
    span = min(.21, first['duration'], second['duration'])
    pad = .035
    x = _clip(mix, first['at'], span)
    padded = _clip(mix, second['at'] - pad, span + 2 * pad)
    norm = np.linalg.norm(x)
    if norm < 1e-4:
        return
    energy = np.cumsum(np.r_[0., padded ** 2])
    levels = np.sqrt(np.maximum(0., energy[len(x):] - energy[:-len(x)]))
    corr = signal.correlate(padded, x, mode='valid') / (norm * levels + 1e-12)
    index = np.argmax(corr)
    at = second['at'] - pad + index / mix.samplerate
    voice = np.linalg.norm(_clip(lead, at, span))
    initial = np.linalg.norm(_clip(lead, seed['at'], span))
    if (initial < .25 * np.linalg.norm(_clip(mix, seed['at'], span))
            or voice > .1 * initial or voice > .18 * levels[index]):
        return
    return float(corr[index]), float(levels[index] / norm)


def _delays(directory, notes, clock, eligible, beat):
    hits = {}
    with ExitStack() as stack:
        mix, lead = [stack.enter_context(sf.SoundFile(str(directory / name)))
                     for name in ('stem-vocals.wav', 'stem-lead.wav')]
        if mix.samplerate != lead.samplerate or mix.samplerate < 8000 or len(mix) != len(lead):
            return {}
        for i, seed in enumerate(notes[:-2]):
            if seed['id'] not in eligible or seed['id'] in hits:
                continue
            step = notes[i+1]['start'] - seed['start']
            if not .18 <= step * beat <= 1.5:
                continue
            def clip(n):
                a = clock[n['id']]
                return dict(at=a['startMs']/1000, duration=(a['endMs']-a['startMs'])/1000)
            first = clip(seed)
            if first['duration'] < .12:
                continue
            previous = first
            chain = {}
            level = 1.
            for j, n in enumerate(notes[i+1:i+9], 1):
                if (n['id'] not in eligible or n['midi'] != seed['midi']
                        or abs(n['start'] - seed['start'] - j*step) > 1e-6
                        or max(n['duration'], seed['duration']) > step * .8):
                    break
                current = clip(n)
                if abs(current['at'] - first['at'] - step*beat*j) > .07 or current['duration'] < .12:
                    break
                evidence = _copy_evidence(mix, lead, previous, current, first)
                if not evidence:
                    break
                similarity, ratio = evidence
                if similarity < (.65 if j == 1 else .48) or not .06 < ratio <= 1.05:
                    break
                level *= ratio
                chain[n['id']] = dict(kind='delay', seed=seed['id'], similarity=similarity, relativeLevel=level)
                previous = current
            if len(chain) >= 2 and level < .67:
                hits.update(chain)
    return hits


def _plateaus(track, start, stop, target):
    t, p = _slice(track, start, min(start + .45, stop))
    if len(t) < 19 or np.max(np.diff(t)) > .016:
        return
    early = p[t < start + .12]
    voiced = early[np.isfinite(early)]
    if len(voiced) < .7 * len(early) or not len(voiced):
        return
    approach = round(float(np.median(voiced)))
    if not 2 <= abs(target - approach) <= 4:
        return
    # Require two neighbouring runs, not a median across one continuous glide.
    def runs(midi):
        indices = np.flatnonzero(abs(p - midi) < .61)
        return [(t[s[0]], t[s[-1]]) for s in np.split(indices, np.where(np.diff(indices) > 1)[0]+1)
                if len(s) and t[s[-1]] - t[s[0]] >= .079]
    for a, b in runs(approach):
        if a - start > .035:
            break
        for c, d in runs(target):
            if 0 < c - b <= .06 and d - c >= .089:
                return approach, (b + c) / 2


def _turn_shape(prev, n, after, clock, eligible, pitch):
    # A leap into a held vowel, or a short alternating figure collapsed
    # to two identical attacks. Anchor both neighbours on both clocks.
    if prev['id'] not in eligible or after['id'] not in eligible:
        return
    for left, right in ((prev, n), (n, after)):
        if (abs(left['start'] + left['duration'] - right['start']) > 1e-6
                or abs(clock[left['id']]['endMs'] - clock[right['id']]['startMs']) > 40):
            return
    if min(prev['duration'], after['duration']) < .25:
        return
    before, target, last = prev['midi'], n['midi'], after['midi']
    if (abs(before - target) >= 5 and abs(before - pitch) >= 4
            and (last == pitch or 0 < (last - target) / (target - pitch) <= 2)):
        return 'leap'
    if before == target and last == pitch and prev['duration'] == .25:
        return 'alternating'


def _steps(notes, clock, eligible, beat, offset, tracks, backing):

    steps, pickups = {}, {}
    for prev, n, after in zip(notes, notes[1:], notes[2:]):
        key, target = n['id'], n.get('midi')
        rest = n['start'] - prev['start'] - prev['duration']
        if (key not in eligible or n['duration'] < .5
                or abs(n['duration']*8 - round(n['duration']*8)) > 1e-6
                or (abs(rest) > 1e-6 and rest < .75)
                or abs(n['start']*4 - round(n['start']*4)) > 1e-6 or beat*.25 < .095):
            continue
        a = clock[key]
        start, stop = a['startMs']/1000, a['endMs']/1000
        both = [_plateaus(tr, start, stop, target) for tr in tracks]
        if not all(both) or both[0][0] != both[1][0] or abs(both[0][1] - both[1][1]) > .025:
            continue
        pitch = both[0][0]
        pivot = (both[0][1] + both[1][1]) / 2
        relative = (pivot - offset) / beat - n['start']
        length = round(4 * relative) / 4
        # The score can anticipate the vowel. Use its actual change of
        # pitch, preserving the word, release and at least a 16th per note.
        if (.25 < relative < .55 and n['duration'] - length >= .25
                and abs(length - relative) * beat <= .12
                and pivot - start >= .15 and stop - pivot >= .15):
            shape = _turn_shape(prev, n, after, clock, eligible, pitch)
            if shape and backing is not None:
                _, other = _slice(backing, start, stop)
                # If the backing also carries this approach we cannot
                # assign the extra pitch to the lead with confidence.
                if (len(other) and np.isfinite(other).mean() < .5
                        and (abs(other - pitch) < .65).mean() < .2):
                    pickups[key] = dict(kind=shape, pitch=pitch, pivotMs=round(pivot*1000), length=length)
                    continue
        # Do not reinterpret a rejected long approach as the shorter
        # sixteenth-note pattern just because the tempo is brisk.
        if (length > .25 or abs(n['duration']*4 - round(n['duration']*4)) > 1e-6 or abs((relative - .25) * beat) > .08
                or pivot - start < .09 or stop - pivot < .1):
            continue
        if rest >= .75:
            # A detached pickup needs its own proof: two stable pitches
            # and the next attack continuing by the same step, without a
            # competing backing line. Never infer it from the previous word.
            # Read the following pitch only. It may also anchor a different
            # singer, in which case changing that anchor is forbidden.
            following = clock.get(after['id'])
            if (not following or after.get('origin') != 'transcribed' or after.get('vocalDelivery')
                    or type(after.get('midi')) is not int or following['midi'] != after['midi']
                    or abs(following['startMs'] - a['endMs']) > 40
                    or after['midi'] - target != target - pitch
                    or abs(target - pitch) > 2 or pivot - start < .15 or stop - pivot < .14
                    or abs(after['start'] - n['start'] - n['duration']) > 1e-6):
                continue
            if backing is None:
                continue
            _, other = _slice(backing, start, stop)
            if len(other) and np.isfinite(other).mean() < .25:
                pickups[key] = dict(kind='pickup', pitch=pitch, pivotMs=round(pivot*1000))
            continue
        if prev['id'] not in eligible:
            continue
        # Within a phrase, the approach must bridge the leap.
        gap = prev['midi'] - pitch
        if not 2 <= abs(gap) <= 5 or gap * (pitch - target) <= 0:
            continue
        returning = (after['id'] in eligible and after['midi'] == pitch
                     and abs(after['start'] - n['start'] - n['duration']) < 1e-6)
        steps[key] = dict(kind='step', pitch=pitch, pivotMs=round(pivot*1000),
                          shape=(gap, pitch-target), returning=returning)
    counts = Counter(v['shape'] for v in steps.values())
    # A single passing pitch needs a return to the same pitch on the next attack.
    return pickups | {k: v for k, v in steps.items() if counts[v['shape']] >= 2 or v['returning']}


def _passing_time(track, start, stop, top, passing, host):
    """Find a short stable pitch on the release, distinct from a slide."""
    t, p = _slice(track, start, stop + .09)
    if len(t) < 20 or np.max(np.diff(t)) > .016:
        return
    before = t < stop - .001
    high = np.flatnonzero(before & (abs(p - top) <= .42))
    if not len(high) or (~before).sum() < 5 or np.mean(abs(p[~before] - host) <= .6) < .55:
        return
    i = high[-1]
    # Continuous pitch on both sides of the inflection. The two trackers
    # must independently locate the same turn immediately before the word.
    held = p[(t >= t[i] - .08) & (t <= t[i])]
    tail = p[before][i+1:]
    if (len(held) < 7 or not np.all(abs(held - top) < .5) or not .07 <= stop-t[i] <= .15
            or np.count_nonzero(abs(tail - passing) <= .42) < 7
            or not np.all(abs(tail - passing) <= .7)):
        return
    return (t[i] + t[i+1]) / 2


def _neighbor_return(track, start, stop, neighbor, midi, host):
    """One turn back to the preceding pitch before continuing by step.
    A drifting pitch or several vibrato cycles do not count as a return."""
    t, p = _slice(track, start, stop + .05)
    if len(t) < 26 or np.max(np.diff(t)) > .016:
        return
    hits = np.flatnonzero((abs(p - neighbor) < .44) & (t < stop))
    if len(hits) < 6 or hits[-1] - hits[0] + 1 != len(hits):
        return
    first, last = t[hits[0]], t[hits[-1]]
    if not (.05 <= last-first <= .14 and .06 <= stop-last <= .15 and first-start >= .12):
        return
    for left, right, pitch in ((first-.11, first, midi), (last, stop, midi), (stop, stop+.05, host)):
        span = p[(t >= left) & (t < right)]
        if len(span) < 4 or not np.all(np.isfinite(span)) or (abs(span-pitch) < .45).mean() < .65:
            return
    return first, last


def _graces(notes, clock, eligible, donors, beat, tracks, backing):
    """A repeated passing tone can borrow a little time from its donor.
    It must not move the next syllable or subdivide the written beat."""
    if backing is None:
        return {}
    candidates, returns = {}, {}
    for index, (n, host) in enumerate(zip(notes, notes[1:])):
        k, h = n['id'], host['id']
        if k not in donors or h not in eligible or k in candidates or k in returns:
            continue
        a, b = clock[k], clock[h]
        gap = host['midi'] - n['midi']
        if (abs(host['start'] - n['start'] - n['duration']) > 1e-6
                or abs(a['endMs'] - b['startMs']) > 15 or n['duration'] * beat < .19):
            continue
        start, stop = a['startMs']/1000, a['endMs']/1000
        if index and 1 <= abs(gap) <= 2 and b['endMs'] - b['startMs'] >= 50 and host['duration']*beat >= .1:
            prev = notes[index-1]
            if (prev['id'] not in eligible or abs(prev['start'] + prev['duration'] - n['start']) > 1e-6
                    or abs(prev['midi'] - n['midi']) > 2 or (n['midi'] - prev['midi']) * gap <= 0):
                continue
            edges = [_neighbor_return(t, start, stop, prev['midi'], n['midi'], host['midi']) for t in tracks]
            if None in edges or any(abs(i-j) > .02 for i, j in zip(*edges)):
                continue
            first, last = np.mean(edges, axis=0)
            _, other = _slice(backing, first, stop)
            # Keep at least half the written donor. Preserve the ratio of
            # the observed grace lengths if the score anticipated the beat.
            span = stop - first
            if not len(other) or np.isfinite(other).mean() >= .25 or span > n['duration']*beat*.6:
                continue
            fraction = min(50., 100*span/(n['duration']*beat))
            returns[h] = dict(kind='return', donor=k, pivotMs=round(first*1000), returnMs=round(last*1000),
                              pitch=prev['midi'], share=round(fraction*(last-first)/span, 2),
                              back=n['midi'], backShare=round(fraction*(stop-last)/span, 2))
            continue
        if abs(gap) not in (3, 4) or b['endMs'] - b['startMs'] < 90 or host['duration'] < .25:
            continue
        for step in (1, 2):
            passing = n['midi'] + (step if gap > 0 else -step)
            turns = [_passing_time(tr, start, stop, n['midi'], passing, host['midi']) for tr in tracks]
            if None in turns or abs(turns[0] - turns[1]) > .02:
                continue
            pivot = sum(turns)/2
            _, other = _slice(backing, pivot, stop)
            if not len(other) or (abs(other - passing) < .6).mean() >= .25:
                continue
            share = round(100*(stop - pivot)/(n['duration']*beat), 2)
            if 0 < share < 50:
                candidates[h] = dict(kind='passing', donor=k, pitch=passing, pivotMs=round(pivot*1000),
                                     shape=(passing - n['midi'], gap), share=share)
                break
    counts = Counter(v['shape'] for v in candidates.values())
    return returns | {k: v for k, v in candidates.items() if counts[v['shape']] >= 2}


def _references(item):
    if isinstance(item, dict):
        for value in item.values():
            yield from _references(value)
    elif isinstance(item, list):
        for value in item:
            yield from _references(value)
    elif isinstance(item, str):
        yield item


def _clipped_releases(notes, eligible, clock, tracks, beat, origin):
    """Restore a clipped last syllable only up to its own decoder release."""
    releases = {}
    for n, after in zip(notes, notes[1:]):
        key = n['id']
        if key not in eligible or n['duration'] > .125:
            continue
        stamp = clock[key]
        onset, stop = stamp['startMs']/1000, stamp['endMs']/1000
        at = n['start']
        until = round((stop - origin) / beat * 4) / 4
        if (abs(origin + at*beat - onset) > .075 or until - at < .25 or until - at > .5
                or after['start'] - until < .5 or until > (int(at // 4)+1)*4):
            continue
        # The two decoders must still hear the same pitch *after* the
        # currently written end. Never borrow an attack from the next word.
        tail = origin + (at + n['duration'])*beat
        def sustained(track):
            t, p = _slice(track, max(onset, tail), stop)
            return len(t) >= 8 and np.mean(abs(p - n['midi']) < .55) >= .8
        if all(sustained(track) for track in tracks):
            releases[key] = until - at
    return releases


def refine_attacks(directory, project, audit):
    """Only fresh, timed audio notes. Keep raw evidence and protected identities intact."""
    source = project.get('source', {})
    analysis = source.get('analysis', {})
    anchors = analysis.get('leadEventAnchors') or {}
    part = next((v for v in project['parts'] if v['id'] == anchors.get('partId') and v['role'] == 'lead'), None)
    audio = project.get('originalAudio')
    if (not part or not audio or source.get('kind') != 'audio' or project.get('arrangement')
            or not anchors.get('notes') or not audio.get('tempo') or audio['tempo'] != project['tempo']):
        return project
    notes = part['notes']
    clock = {a['noteId']: a for a in anchors['notes']}
    ids = {n['id'] for n in notes}
    if len(clock) != len(anchors['notes']) or len(ids) != len(notes):
        return project
    protected = {n.get('tieTo') for n in notes}
    slurred = {n['slurTo'] for n in notes if n.get('slurTo')}
    protected.update(a.get('vowelFrom') for a in clock.values())
    for k, data in analysis.items():
        if k == 'independentVocals' and isinstance(data, dict):
            # Optional arrangement cues must never veto a better lead reading.
            data = {key: value for key, value in data.items() if key != 'stackedTurns'}
        if k not in ('leadEventAnchors', 'sungWords', 'leadOnsetPreview'):
            protected.update(ids.intersection(_references(data)))
    plain = {n['id'] for n in notes if n['id'] not in protected and n['id'] in clock
                and type(n.get('midi')) is int and clock[n['id']]['midi'] == n['midi']
                and not clock[n['id']].get('vowelFrom') and n.get('origin') == 'transcribed'
                and n.get('velocity', 1) > 0
                and not any(n.get(k) for k in ('vocalDelivery','lyric','slurTo','tieTo','sourceRef','vocalTask',
                                                'graceBefore','ornament','sourceTuplet','locked','articulation'))}
    eligible = plain - slurred
    # The end of a recognized slur is still a separate sung pitch. It can
    # support a grace on the following note, but never rewrite the slur.
    donors = eligible | {n['slurTo'] for n in notes if n.get('slurTo') in plain
                         and n.get('origin') == 'transcribed' and not n.get('locked')}
    words = analysis.get('sungWords') or {}
    preview = analysis.get('leadOnsetPreview') or {}
    skip = {w['noteId'] for w in words.get('words', [])} | {n['noteId'] for n in preview.get('gestures', [])}
    beat = 60 / audio['tempo']
    try:
        echoes = _delays(directory, notes, clock, eligible - skip, beat)
    except (OSError, ValueError, sf.LibsndfileError):
        echoes = {}
    try:
        backing = _track(directory / 'backing' / 'vocals-fcpe.npz')
    except (OSError, ValueError, KeyError, EOFError, BadZipFile):
        backing = None
    try:
        tracks = [_track(directory / d / 'vocals-fcpe.npz') for d in ('game', 'branch-scores')]
        steps = _steps(notes, clock, eligible - echoes.keys(), beat, audio['offsetSeconds'], tracks, backing)
        occupied = echoes.keys() | steps.keys()
        graces = _graces(notes, clock, eligible - occupied, donors - occupied, beat, tracks, backing)
        releases = _clipped_releases(notes, eligible - occupied - graces.keys() - skip, clock, tracks,
                                     beat, audio['offsetSeconds'])
    except (OSError, ValueError, KeyError, EOFError, BadZipFile):
        steps, graces, releases = {}, {}, {}
    if not echoes and not steps and not graces and not releases:
        return project
    edited, timing, changed = [], [], {}
    for n in notes:
        key = n['id']
        a = clock.get(key)
        if key in echoes:
            audit.append({**a, **echoes[key]})
            continue
        extra = key + '-landing'
        if key in steps and extra not in ids and extra not in clock:
            step = steps[key]
            length = step.get('length', .25)
            head = {**n, 'midi': step['pitch'], 'duration': length, 'slurTo': extra}
            tail = {**n, 'id': extra, 'start': n['start']+length, 'duration': n['duration']-length}
            edited.extend([head, tail])
            timing.extend([{**a, 'midi': head['midi'], 'endMs': step['pivotMs']},
                           {**a, 'noteId': extra, 'startMs': step['pivotMs'], 'vowelFrom': key}])
            changed[key] = head
            audit.append({**a, **step})
            continue
        if key in releases:
            audit.append({**a, 'kind': 'release', 'before': n['duration'], 'after': releases[key]})
            n = {**n, 'duration': releases[key]}
        if key in graces:
            grace = graces[key]
            heads = [(grace['pitch'], grace['share'])]
            if 'back' in grace:
                heads.append((grace['back'], grace['backShare']))
            n = {**n, 'graceBefore': [dict(midi=pitch, hostMidi=n['midi'], type='eighth',
                                           slash=True, slurToHost=True, stealPrevious=share)
                                      for pitch, share in heads]}
            audit.append({**a, **grace})
        edited.append(n)
        if a:
            timing.append(a)
    updated = {**analysis, 'leadEventAnchors': {**anchors, 'notes': timing}}
    layers = analysis.get('independentVocals')
    if isinstance(layers, dict) and layers.get('stackedTurns'):
        touched = echoes.keys() | changed.keys() | releases.keys() | graces.keys()
        updated['independentVocals'] = {**layers, 'stackedTurns': [
            turn for turn in layers['stackedTurns'] if touched.isdisjoint(_references(turn))]}
    if words and changed:
        updated['sungWords'] = {**words, 'words': [
            {**w, 'midi': changed[w['noteId']]['midi'], 'duration': changed[w['noteId']]['duration']} if w['noteId'] in changed else w
            for w in words['words']]}
    if preview and (changed or graces):
        gestures = [v for v in preview['gestures'] if v['noteId'] not in changed and v['noteId'] not in graces]
        if gestures:
            updated['leadOnsetPreview'] = {**preview, 'gestures': gestures}
        else:
            updated.pop('leadOnsetPreview')
    changes = list(analysis.get('transforms', []))
    if releases:
        changes.append(f'根据主唱和总人声持续的音高，恢复 {len(releases)} 处过早收掉的句尾音。')
    if echoes:
        changes.append(f'排除 {len(echoes)} 个逐次衰减且未见主唱重唱的延迟回声。')
    if changed:
        changes.append(f'两条人声轨都出现稳定落点，恢复 {len(changed)} 处同字转音。')
    if graces:
        changes.append(f'两条人声轨都出现的短过渡音有 {len(graces)} 处，记作倚音，保留下一字的起拍。')
    updated['transforms'] = changes
    return {**project, 'parts': [{**v, 'notes': edited} if v is part else v for v in project['parts']],
            'source': {**source, 'analysis': updated}}
