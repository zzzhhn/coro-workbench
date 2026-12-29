"""Check individual GM proposals against the drum stem on the original clock."""
from __future__ import annotations

from collections import Counter
from pathlib import Path

import numpy as np
from scipy.fft import rfft
from scipy.signal import find_peaks
from scipy.spatial import cKDTree

from .stem_signal import samples

VERSION = 'stem-kit-hits-1'
STEM_PROPOSAL_VERSION = 'drum-stem-attacks-5'
RATE, FPS = 24000, 200
KICK = {35, 36}
TOM = {41, 43, 45, 47, 48, 50}
SNARE = {37, 38, 39, 40}
METAL = {42, 44, 46, 49, 51, 52, 53, 55, 57, 59, 69, 70, 82}
LONG_CYMBALS = {49, 51, 52, 55, 57, 59}


def _bands(x, check):
    # 40 ms helps separate the kick and shell, while the 5 ms hop preserves
    # a fast rise. Treat a silenced frequency band as missing evidence.
    size = RATE // 25
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, size//2), size)[::RATE//FPS]
    window = np.hanning(size).astype('float32')
    bands = np.zeros((len(frames), 4))
    for at in range(0, len(frames), 512):
        check()
        spectrum = abs(rfft(frames[at:at+512]*window, axis=1)) ** 2
        for i, (a, b) in enumerate(((1, 5), (5, 16), (16, 140), (140, 440))):
            bands[at:at+len(spectrum), i] = spectrum[:, a:b].sum(axis=1)
    return 10*np.log10(1e-12 + bands / size ** 2)


def _family(pitch):
    if pitch in KICK:
        return 'kick', 0
    if pitch in TOM:
        return 'tom', 1
    if pitch in SNARE:
        return 'snare', 2
    if pitch in METAL:
        return 'metal', 3
    return 'percussion', 2


def _attacks(bands, floor):
    """A sharp stick sound can occur under a louder, decaying cymbal."""
    relative = bands - floor
    strength = relative.max(axis=1)
    peaks = find_peaks(strength, height=-16, distance=15, prominence=6)[0]
    # Require a rise relative to the entire preceding 20-50 ms, so ringing
    # and vibrato cannot repeatedly trigger the same drum. Each band votes
    # in proportion to its level above that band's quiet background.
    prev = np.maximum.reduce([np.roll(relative, k, axis=0) for k in range(4, 11)])
    novelty = (np.clip(relative - prev, 0, 22) * np.maximum(relative + 22, 0)).sum(axis=1)
    novelty[:10] = 0
    attacks = find_peaks(novelty, distance=17, height=180, prominence=50)[0]
    # Use the transient for a new proposal. Do not let a later peak in its
    # decay qualify as a second observation of the same sound.
    if len(attacks):
        i = np.searchsorted(attacks, peaks)
        nearest = np.minimum(abs(peaks-attacks[np.maximum(0, i-1)]),
                             abs(peaks-attacks[np.minimum(i, len(attacks)-1)]))
        peaks = np.union1d(attacks, peaks[nearest >= 15])
    return peaks[(peaks >= 9) & (peaks+20 < len(bands))], novelty


def _kick_body(bands, frame, floor, *, unlabelled=False):
    """A kick can briefly peak in the shell band before the low body rings out."""
    if frame < 14 or frame+28 >= len(bands):
        return None
    hit = bands[frame-6:frame+14]
    at = frame - 6 + int(hit[:, 0].argmax())
    low = bands[at, 0]
    if low < floor[0]-6 or low - bands[frame-14:frame-3, 0].min() < 10:
        return None
    bottom, upper = np.median(bands[at+6:at+14, :2], axis=0)
    if bottom < low-12 or bottom-upper < 12 or hit[:, 1].max()-upper < 10:
        return None
    # Without a kit label also reject a flat bass note and a shell with
    # only a faint low partial. Compare absolute as well as normalized levels.
    if unlabelled and (bottom > low-1 or low < hit[:, 1].max()-6):
        return None
    return low-floor[0], low-bottom


def _masked_kicks(peaks, candidates, bands, floor, report, check):
    """A simultaneous bright attack can outrank the foot in the first 20 ms.

    Compare only the low body with independently identified kicks, after
    checking that the shell has died away. Never vote with these recoveries.
    """
    labelled = {round(e['start']*FPS)+2: e['midi'] for e in candidates}
    examples, masked = [], []
    for i, frame in enumerate(peaks):
        if i % 128 == 0:
            check()
        if frame in labelled and labelled[frame] not in KICK:
            continue
        shape = _kick_body(bands, frame-2, floor, unlabelled=True)
        if shape is None:
            continue
        if frame in labelled:
            examples.append(shape)
            continue
        peak = bands[frame-3:frame+7].max(axis=0)
        rise = peak - np.percentile(bands[frame-15:frame-4], 75, axis=0)
        if rise[0] >= 12 and rise[1] >= 9 and any(
                peak[b] >= max(-63, floor[b]-8) and rise[b] >= 9 for b in (2, 3)):
            masked.append((frame, shape))
    if len(examples) < 4 or not masked:
        return
    counts = cKDTree(examples).query_ball_point([s for _, s in masked], r=5, return_length=True)
    for (frame, _), count in zip(masked, counts):
        if count < 4:
            continue
        start = round((frame-2)/FPS, 4)
        report['recovered'].append(dict(seconds=start, midi=36, reason='masked_kick_body',
                                        otherAttacks=int(count)))
        candidates.append(dict(start=start, end=start+.01, midi=36, program=128, isDrum=True,
                               velocity=.65, evidenceOrigins=[STEM_PROPOSAL_VERSION]))


def _noisy_attack(bands, frame, peak, relative, rise):
    """When a bright snare and a hat share the transient, measure the tail.

    A noise hit can be equally strong in the last two bands. Its attack
    still needs to separate from the bass and from the previous stroke.
    No metric information or other song enters the comparison.
    """
    mid, top = relative[2:]
    if (peak[2:].min() < -62 or relative[0] > -13 or relative[1] > -9 or
            max(mid, top) < -8 or min(mid, top) < -14 or min(rise[2:]) < 10):
        return
    decay = peak[2:] - np.median(bands[frame+9:frame+18, 2:], axis=0)
    if min(decay) < 4:
        return
    if mid >= -6 and decay[0] <= 16:
        pitch = 38
    elif top >= -8 and top-mid >= 3 and decay[0] > 16:
        pitch = 42
    else:
        return
    return pitch, (mid, top, *np.clip(decay, 0, 28))


def _ringing_shell(bands, frame, peak, relative, rise):
    """A snare with a pitched shell: body and wires ring and decay together.

    A kick loses the high bands almost immediately. A tom can have a long
    shell, but no independent bright tail. Require both and a clean release.
    """
    if (frame + 28 > len(bands) or peak[1:].min() < -60 or relative[1:].min() < -7
            or rise[1:].min() < 12 or peak[1] < peak[0]):
        return
    tail = np.median(bands[frame+9:frame+18], axis=0)
    drop = peak[1:] - tail[1:]
    # One band may still be swelling during the first 70 ms.
    if tail[1] < tail[0] + 2 or np.median(drop) < 1 or min(drop) < -2 or max(drop) > 12:
        return
    release = tail[1:] - np.median(bands[frame+20:frame+28, 1:], axis=0)
    if min(release) < 3:
        return
    return 38, (*relative[1:], *drop)


def _repeated_noise(hits, report, reason='repeated_noise_decay'):
    for pitch in (38, 42):
        group = [(f, x) for f, (m, x) in hits if m == pitch]
        if len(group) < 4:
            continue
        shapes = np.array([x for _, x in group])
        neighbours = cKDTree(shapes).query_ball_point(shapes, r=6, return_length=True)
        for (frame, _), count in zip(group, neighbours):
            if count < 4:
                continue
            start = round((frame-2)/FPS, 4)
            report['recovered'].append(dict(seconds=start, midi=pitch, reason=reason,
                                            otherAttacks=int(count)-1))
            yield dict(start=start, end=start+.01, midi=pitch, program=128, isDrum=True,
                       velocity=.65, evidenceOrigins=[STEM_PROPOSAL_VERSION])


def _stroke_colours(peaks, candidates, bands, floor, report, check):
    """Distinguish a sustained hiss and a rim click from a shell.

    Work only on independently measured transients, never a beat grid.
    Repeated examples must agree on both the attack and the release. In
    particular do not count a second hit as a long tail on the first.
    """
    known = {round(e['start']*FPS)+2: e for e in candidates}
    voices = {37: [], 42: [], 46: []}
    shells = 0
    for i, frame in enumerate(peaks):
        if i % 128 == 0:
            check()
        if frame < 15 or frame + 29 >= len(bands):
            continue
        event = known.get(frame)
        if event and event['midi'] == 36:
            continue
        peak = bands[frame-3:frame+7].max(axis=0)
        low, shell, mid, high = peak-floor
        if low > -13 or shell > -9 or max(peak[2:]) < -64:
            continue
        rise = peak - np.percentile(bands[frame-15:frame-4], 75, axis=0)
        decay = peak - np.median(bands[frame+9:frame+18], axis=0)
        bright = peak[3] - peak[2]
        if event and event['midi'] == 38 and mid >= -6 and shell >= -26 and min(rise[2:]) >= 10:
            shells += 1
        if (bright > 3 and high >= -17 and rise[3] >= 7 and 1 < decay[3] <= 12 and
                (i+1 == len(peaks) or peaks[i+1]-frame > .165*FPS) and
                peak[3] - bands[frame+7:frame+26, 3].min() <= 18):
            late = peak[3] - np.median(bands[frame+18:frame+28, 3])
            if 1 < late <= 18:
                voices[46].append((frame, [max(-24, mid), high, decay[3], late]))
        elif (event and event['midi'] == 38 and shell < -23 and mid >= -16 and high < -2 and rise[2] >= 10
              and peak[2]-peak[1] >= 27 and bright <= -8 and 7 < decay[2] < 30):
            voices[37].append((frame, [mid, max(-24, high), .6*decay[2], .5*np.clip(decay[3], 0, 25)]))
        elif (not event and shell < -16 and mid > -19 and high > -20 and rise[2] > 8 and rise[3] > 10
              and (i+1 == len(peaks) or peaks[i+1]-frame >= .12*FPS)
              and decay[2] > 14 and decay[3] > 16 and bright >= -12):
            voices[42].append((frame, [mid, high, .5*decay[2], .5*decay[3]]))
    for midi, observations in voices.items():
        # A weak snare is not a side stick just because it lacks bass.
        # We need a contrasting body sound in the very same kit.
        if len(observations) < 4 or (midi == 37 and shells < 8):
            continue
        shapes = [shape for _, shape in observations]
        counts = cKDTree(shapes).query_ball_point(shapes, r=7, return_length=True)
        for (frame, _), count in zip(observations, counts):
            if count < 4:
                continue
            event = known.get(frame)
            seconds = round((frame-2)/FPS, 4)
            if event:
                report.setdefault('colours', []).append(dict(seconds=seconds, fromMidi=event['midi'],
                    toMidi=midi, otherAttacks=int(count)-1))
                event['midi'] = midi
            else:
                report['recovered'].append(dict(seconds=seconds, midi=midi, reason='repeated_hat',
                                                otherAttacks=int(count)-1))
                candidates.append(dict(start=seconds, end=seconds+.01, midi=midi, program=128,
                                       isDrum=True, velocity=.53, evidenceOrigins=[STEM_PROPOSAL_VERSION]))


def _quiet_divisions(events, bands, floor, grid, report, check):
    """Check for repeated quiet taps between stronger strokes.

    A soft tick can be 20 dB below a backbeat in the same band. Use the
    actual stronger attack as the clock. A subdivision pattern alone never
    authorises a stroke and mixed beats remain on their original grid.
    """
    if not grid or not 65 <= grid['bpm'] <= 155 or not events or grid.get('confidence') == 0:
        return
    beat = 60 / grid['bpm']
    tol = min(.036, .018/beat)
    frames = {round(e['start']*FPS)+2: e for e in events}
    times = sorted(frames)
    occupied = np.array(times)
    groups = {1: [], 2: []}
    for i, where in enumerate(times):
        if i % 128 == 0:
            check()
        at = (frames[where]['start'] - grid['offsetSeconds'])/beat
        if abs(at-round(at)) > tol:
            continue
        here = (occupied[i+1:i+6] - where)/(FPS*beat)
        if any(abs(t-round(t*3)/3) > .025 for t in here if t < 1 - tol):
            continue
        for cell in groups:
            aim = where + round(cell*beat*FPS/3)
            if aim < 12 or aim + 12 >= len(bands):
                continue
            peak = bands[aim-2:aim+3, 2:]
            before = bands[aim-10:aim-4, 2:].mean(axis=0)
            after = bands[aim+5:aim+12, 2:].mean(axis=0)
            rise = peak - np.maximum(before, after)
            edge, band = np.unravel_index(rise.argmax(), rise.shape)
            k = int(aim + edge - 2)
            delta = (k-where)/(beat*FPS)
            if (abs(delta-cell/3) > .018 or abs(at+delta-round(at)-cell/3) > tol or
                    peak[edge,band] < -64 or peak[edge,band]-floor[band+2] < -24 or rise[edge,band] < 6):
                continue
            if (bands[k-2:k+4, :2].max(axis=0)-floor[:2]).max() > -14:
                continue
            levels = peak.max(axis=0)-floor[2:]
            # A dry click under a decaying cymbal may be just as bright
            # in absolute level. Only the newly arrived energy votes.
            midi = 37 if levels[0]-levels[1] > 6 or peak[:,1].max()-before[1] < 4 else 42
            groups[cell].append((round(at), k, [*np.maximum(levels,-28), .5*min(24,rise[edge,band])], midi))
    for cell, hits in groups.items():
        for idx, (pulse, k, shape, midi) in enumerate(hits):
            # The same colour must recur locally on independent beats.
            near = hits[max(0, idx-12):idx+13]
            peers = sum(0 < abs(j-pulse) <= 12 and np.linalg.norm(np.subtract(shape,s)) <= 8 for j, _, s, _ in near)
            start_at = max(0, np.searchsorted(occupied, k)-1)
            if peers < 2 or np.min(np.abs(occupied[start_at:start_at+2]-k)) < .1*FPS:
                continue
            start = round((k-2)/FPS, 4)
            report['recovered'].append(dict(seconds=start, midi=midi, reason='subdivision_transient',
                                            otherAttacks=int(peers), subdivision=cell))
            events.append(dict(start=start, end=start+.01, midi=midi, program=128,
                               isDrum=True, velocity=.45, evidenceOrigins=[STEM_PROPOSAL_VERSION]))


def _propose_stem_attacks(bands, ref, floor, report, check, grid):
    """Seed only well-supported kick, snare and hat candidates from stem attacks."""
    peaks, _ = _attacks(bands, floor)
    candidates, bodies, noise, shells = [], [], [], []
    for frame in peaks:
        check()
        peak = bands[frame-3:frame+7].max(axis=0)
        relative = peak-floor
        rise = peak - np.percentile(bands[max(0, frame-15):frame-4], 75, axis=0)
        # A quiet overtone can top its own band without dominating the attack.
        weight = relative + .5*np.clip(rise, 0, 20) + .35*(peak-peak.max())
        runner_up, band = np.argsort(weight)[-2:]
        target = candidates
        if (band == 1 or ref[band] < -63 or relative[band] < -12
                or rise[band] < 9 or weight[band] - weight[runner_up] < 4):
            # Reconsider only undecided hits. Require multiple independent
            # examples of the same attack and decay elsewhere in the stem.
            shell = _ringing_shell(bands, frame, peak, relative, rise)
            if shell:
                shells.append((frame, shell))
                continue
            if {band, runner_up} == {2, 3}:
                observed = _noisy_attack(bands, frame, peak, relative, rise)
                if observed:
                    noise.append((frame, observed))
                continue
            if ({band, runner_up} != {0, 1} or min(ref[:2]) < -63 or rise[0] < 12 or rise[1] < 9
                    or not _kick_body(bands, frame-2, floor, unlabelled=True)):
                continue
            band, target = 0, bodies
        elif band == 0 and np.median(bands[frame+7:frame+14, 0]) < peak[0]-16:
            continue
        pitch = {0:36, 2:38, 3:42}[band]
        onset = round((frame-2)/FPS, 4)
        target.append(dict(start=onset, end=onset+.01, midi=pitch, program=128, isDrum=True,
                           velocity=.65, evidenceOrigins=[STEM_PROPOSAL_VERSION]))
    if len(bodies) >= 4:
        report['recovered'].extend(dict(seconds=e['start'], midi=e['midi'], reason='two_band_decay')
                                   for e in bodies)
        candidates.extend(bodies)
    candidates.extend(_repeated_noise(noise, report))
    candidates.extend(_repeated_noise(shells, report, 'ringing_shell'))
    _masked_kicks(peaks, candidates, bands, floor, report, check)
    _stroke_colours(peaks, candidates, bands, floor, report, check)
    _quiet_divisions(candidates, bands, floor, grid, report, check)
    return sorted(candidates, key=lambda e: e['start'])


def _unlabelled_hit(frame, peak, tail, rise, votes):
    """Recover at most one quiet layer for an unlabelled, isolated attack."""
    if len(votes) < 6:
        return
    options = []
    for family, band in [('kick', 0), ('tom', 1), ('snare', 2), ('metal', 3)]:
        members = [n[family] for n in votes if family in n]
        if len(members) < .6 * len(votes) or peak[band] < -11 or rise[band] < 9:
            continue
        if family == 'kick' and tail[0] < peak[0]-16:
            continue
        midi, count = Counter(e['midi'] for e in members).most_common(1)[0]
        if count < .6 * len(members):
            continue
        options.append((count, peak[band], midi, members))
    if not options:
        return
    count, _, midi, members = max(options)
    velocity = float(np.median([e['velocity'] for e in members]))
    onset = round((frame-2)/FPS, 4)
    return (dict(start=onset, end=onset+.01, midi=midi, program=128, isDrum=True,
                 velocity=round(.86*velocity, 3), evidenceOrigins=[VERSION]), count)


def _recurrences(events, bands, floor, report, check):
    """Compare attack *and decay* of repeated sounds, independent of the beat.

    Only measured transients are eligible. The neighbours are always original
    observations, never our own additions. A missing beat stays missing.
    """
    peaks, novelty = _attacks(bands, floor)
    if len(peaks) < 12:
        return events
    peak = np.maximum.reduce([bands[peaks + j] for j in range(-4, 7)]) - floor
    tail = np.median(np.stack([bands[peaks+j] for j in range(9, 18)]), axis=0) - floor
    before = np.minimum.reduce([bands[peaks-j] for j in range(4, 10)]) - floor
    rise = peak - before
    # A low drum and its first overtone can have identical attack levels
    # and very different tails. Keep the absolute levels as well as the shape.
    # A fall in an already inaudible band describes separator noise. Apply
    # the floor before subtracting, in particular for short high clicks.
    attack_level = np.maximum(peak, -25)
    release_level = np.maximum(tail, -28)
    features = np.column_stack((attack_level, release_level*.6,
                                np.clip(attack_level-release_level, 0, 20)*.5))
    labels, unmatched = [{} for _ in peaks], []
    for e in events:
        point = e['start']*FPS
        right = int(np.searchsorted(peaks, point))
        i = min((max(0,right-1), min(len(peaks)-1,right)), key=lambda k: abs(peaks[k]-point))
        family = _family(e['midi'])[0]
        if abs(peaks[i]-point) <= 11 and family not in labels[i]:
            labels[i][family] = e
        else:
            unmatched.append(e)
    known = np.array([i for i,d in enumerate(labels) if d])
    if len(known) < 8:
        return events
    distances, indices = cKDTree(features[known]).query(features, k=min(len(known), 13))
    occupied = np.zeros(len(bands), dtype=bool)
    for e in events:
        at = round(e['start']*FPS)
        occupied[max(0, at-15):at+16] = True
    result = unmatched
    for i, frame in enumerate(peaks):
        if i%256 == 0:
            check()
        current = labels[i].copy()
        neighbors = [labels[known[k]] for d,k in zip(distances[i], indices[i])
                     if d < 10 and abs(frame-peaks[known[k]]) > FPS*.25]
        if len(neighbors) >= 5:
            for family, band in [('kick',0), ('snare',2), ('metal',3)]:
                votes = Counter(group[family]['midi'] for group in neighbors if family in group)
                if family in current or not votes:
                    continue
                midi, count = votes.most_common(1)[0]
                if (count < .74*len(neighbors) or peak[i,band] < -11 or rise[i,band] < 7 or
                        (family == 'kick' and tail[i,0] < peak[i,0]-16)):
                    continue
                # Restore the attack at the original hit if another kit layer
                # is present. Do not quantize it here or invent its duration.
                onset = min((e['start'] for e in current.values()), default=round((frame-2)/FPS, 4))
                group = [n[family] for n in neighbors if family in n and n[family]['midi']==midi]
                gain = np.median([e['velocity'] for e in group])
                current[family] = dict(start=onset, end=onset+.01, midi=midi, program=128,
                                       isDrum=True, velocity=round(float(gain), 3), evidenceOrigins=[VERSION])
                report['recovered'].append(dict(seconds=onset, midi=midi, votes=count, neighbors=len(neighbors)))
            for family in tuple(current):
                # Do not erase a unique fill. A competing label needs both a
                # supported explanation and near-unanimous counterevidence.
                if family not in ('tom', 'snare', 'kick', 'percussion') or len(current) < 2:
                    continue
                if (sum(family in n for n in neighbors) <= .13*len(neighbors) and
                        any(k != family and sum(k in n for n in neighbors) >= .8*len(neighbors)
                            for k in current)):
                    report['withheld'].append(dict(event=current.pop(family), reason='same_sound_competitor'))
        if not current and not occupied[frame] and novelty[frame] >= 180 and distances[i,0] < 8:
            similar = [labels[known[k]] for d,k in zip(distances[i], indices[i])
                       if d < 14 and abs(frame-peaks[known[k]]) > FPS*.25][:9]
            inferred = _unlabelled_hit(frame, peak[i], tail[i], rise[i], similar)
            if inferred:
                event, count = inferred
                result.append(event)
                report['recovered'].append(dict(seconds=event['start'], midi=event['midi'],
                                                votes=count, neighbors=len(similar), isolated=True))
        result.extend(current.values())
    return sorted(result, key=lambda e: (e['start'], e['midi']))


def _check_release(event, bands, floor, report):
    """Do not let a short, bright transient ring for a whole beat in playback.

    Check after neighbour voting so a mislabeled repeated hit cannot bring
    back an unsupported wash. A short hit can still mark a real subdivision.
    """
    if event['midi'] not in LONG_CYMBALS:
        return event
    frame = round(event['start'] * FPS)
    start = max(0, frame-5)
    peak = start + int(np.argmax(bands[start:frame+10, 3]))
    tail = bands[peak+18:peak+30, 3]
    if len(tail) < 12:
        return event
    # Require a substantial fall AND a quiet tail in the recording. A bright
    # stick transient on a genuinely sustained cymbal can also fall quickly.
    level = float(np.median(tail))
    drop = float(bands[peak, 3] - level)
    if drop < 15 or level > floor[3]-12:
        return event
    report['shortened'].append(dict(seconds=event['start'], fromMidi=event['midi'],
                                    toMidi=42, decayDb=round(drop, 1)))
    return dict(event, midi=42)


def _group_hits(events):
    groups = []
    for event in sorted(events, key=lambda e: e['start']):
        if not groups or event['start'] - groups[-1][0]['start'] > .04:
            groups.append([])
        groups[-1].append(event)
    return groups


def _check_kick_bodies(events, bands, floor, report):
    """A fill can mask a familiar low attack in the full-spectrum neighbours.

    Use only attacks already present. Require a persistent sub-bass body,
    fast loss of the upper partial and strong *within-recording* agreement.
    A ringing tom or a song without corroborating kicks stays untouched.
    """
    groups = _group_hits(events)
    strong, votes = [], []
    for group in groups:
        frame = round(group[0]['start'] * FPS)
        if not _kick_body(bands, frame, floor, unlabelled='proposalVersion' in report):
            continue
        strong.append(group)
        votes.extend(e['midi'] for e in group if e['midi'] in KICK)
    if len(votes) < max(8, .75 * len(strong)):
        return events
    midi = Counter(votes).most_common(1)[0][0]
    for group in strong:
        start = group[0]['start']
        if not any(e['midi'] in KICK for e in group):
            group.append(dict(start=start, end=start+.01, midi=midi, program=128, isDrum=True,
                              velocity=.82, evidenceOrigins=[VERSION]))
            report['recovered'].append(dict(seconds=start, midi=midi, votes=len(votes),
                                            neighbors=len(strong), reason='low_body'))
        for event in group.copy():
            if event['midi'] in TOM:
                group.remove(event)
                report['withheld'].append(dict(event=event, reason='kick_overtone'))
    return sorted((e for g in groups for e in g), key=lambda e: (e['start'], e['midi']))


def _limit_accents(events, bands):
    """A click and a full snare can have the same peak but very different energy."""
    if not events:
        return events
    energy = 10 ** (.1 * bands)
    observed = []
    for event in events:
        frame = round(event['start'] * FPS)
        index = _family(event['midi'])[1]
        left = max(0, frame-4)
        peak = left + int(bands[left:frame+7, index].argmax())
        level = 10*np.log10(energy[max(peak-2, 0):peak+19].mean(axis=0) + 1e-12)
        observed.append((index, level))
    loud = np.percentile([level for _, level in observed], 95, axis=0)
    result = []
    for event, (index, level) in zip(events, observed):
        # Preserve dynamics of softer strokes with mild compression. High
        # hats need more headroom for very short closures than drum shells.
        body = (.88, .74, .78, .72)[index]
        delta = min(1., level[index] - loud[index] + 1)
        limit = body * 10 ** (delta / (32 if index == 3 else 24))
        gain = min(event['velocity'], max(.07, limit))
        result.append(dict(event, velocity=round(float(gain), 3)))
    return result


def resolve_hits(events: list[dict], path: Path, check=lambda: None, *, from_stem=False, grid=None) -> tuple[list[dict], dict]:
    """Keep independent simultaneous instruments; reconcile competing shell labels."""
    report = dict(version=VERSION, status='insufficient', withheld=[], shortened=[], measured=[], recovered=[],
                  claimsInstrumentTruth=False)
    if not events and not from_stem:
        return events, report
    x = samples(path, RATE, check)
    if not len(x):
        return events, report
    bands = _bands(x, check)
    ref = np.percentile(bands, 99, axis=0)
    if ref.max() < -75:
        return events, report
    floor = np.maximum(ref, max(ref.max()-28, -75))
    if from_stem:
        events = _propose_stem_attacks(bands, ref, floor, report, check, grid)
        report.update(proposalVersion=STEM_PROPOSAL_VERSION, sourceCount=len(events), proposedEvents=events)
        if not events:
            return events, report
    # A model can name the same physical transient twice within a few frames.
    output = []
    for group in _group_hits(events):
        t = round(group[0]['start'] * FPS)
        if t < 0 or t >= len(bands):
            report['withheld'].extend({'event': e, 'reason': 'outside_stem'} for e in group)
            continue
        local = bands[max(t-5, 0):t+10]
        peak = local.max(axis=0)
        before = bands[max(0, t-15):max(t-3, 0)]
        base = np.percentile(before, 25, axis=0) if len(before) else floor-40
        gain = peak-base
        relative = peak-floor
        tail = bands[t+11:t+19]
        ringing = len(tail) and np.median(tail[:, 1]) > peak[1]-14
        survivors = {}
        for event in group:
            kind, index = _family(event['midi'])
            weight = float(relative[index])
            rise = float(gain[index])
            reason = None
            if peak.max() < ref.max()-35 or weight < -29 or (weight < -16 and rise < 4):
                reason = 'below_local_support'
            elif rise < 1.5 and weight < -5:
                reason = 'decay_without_attack'
            elif kind == 'tom' and any(e['midi'] in KICK for e in group) and (
                    not ringing or peak[1] < peak[0]-10 or weight < relative[0]-10):
                reason = 'kick_overtone'
            elif kind in survivors:
                reason = 'duplicate_attack'
            if reason:
                report['withheld'].append({'event': event, 'reason': reason})
            else:
                # Preserve quieter ornaments. A hat transient should not have
                # the same impact as a kick just because both top their band.
                body = .66 if kind == 'metal' else .76 if kind == 'tom' else .82
                velocity = np.clip(body + weight/41 + min(0., (rise-5)/40), .12, .98)
                survivors[kind] = dict(event, velocity=round(float(velocity), 3))
        if 'tom' in survivors and 'snare' in survivors:
            # The dry snare and a simultaneous low tom need distinct evidence.
            # A persistent tuned shell can carry on under a short noisy hit.
            body = len(tail) and np.median(tail[:, 1]) > peak[1]-10
            if not (body and gain[1] >= 8 and gain[2] >= 8 and relative[1] > -9):
                reject = 'snare' if relative[1] > relative[2]+7 and gain[1] > gain[2] else 'tom'
                report['withheld'].append({'event': survivors.pop(reject), 'reason': 'competing_shell'})
        if survivors:
            output.extend(survivors.values())
        report['measured'].append(dict(seconds=group[0]['start'], bandDb=relative.round(1).tolist(),
                                       attackDb=gain.round(1).tolist()))
    if not from_stem:
        output = _recurrences(output, bands, floor, report, check)
    output = _check_kick_bodies(output, bands, floor, report)
    output = [_check_release(e, bands, floor, report) for e in output]
    output = _limit_accents(output, bands)
    report.update(status='measured', sourceCount=len(events), kept=len(output))
    return output, report
