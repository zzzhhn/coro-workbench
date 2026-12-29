"""Reconcile two complete, time-anchored vocal hypotheses before the review queue.

GAME on the vocal mix remains available. KARA2 does not identify singers.
A second GAME decode can supply a different articulation or a foreground
pitch only when it is audible and the pitch contour corroborates it.
"""
from __future__ import annotations

from bisect import bisect_right
import copy
import logging
import math

import numpy as np

from .singing_score import estimate_vocal_phase, infer_score_rhythm
from .backing_spectrum import BASE, FPS, RATE, _spectrum, backing_contour
from .lead_recovery import recover_phrases
from .narration import mark_narration
from .refrain import reconcile_refrain
from .stem_signal import samples
from .storage import Cancelled, atomic_json, read_json

VERSION = 'foreground-path-10'


def _events(line):
    notes, clock = line
    timing = {r['noteId']: r for r in clock}
    if len(timing) != len(clock) or len(notes) != len(clock):
        raise ValueError('Ambiguous source clock')
    result = []
    for n in notes:
        row = timing[n['id']]
        a, b = row['sourceStartSeconds'], row['sourceEndSeconds']
        if row.get('fallback') or not 0 <= a < b or not math.isfinite(b):
            raise ValueError('Unanchored vocal event')
        result.append(dict(id=n['id'], start=a, end=b, midi=n['midi'],
                           spoken=n.get('vocalDelivery') == 'spoken', sourceIds=row['sourceIds']))
    return result


def _path(offers):
    """Maximum-weight independent intervals with short-range voice-leading costs."""
    ordered = sorted(offers, key=lambda o: o[0]['end'])
    ends = [n['end'] for n, _ in ordered]
    scores, back = [], []
    # prefix[k] ends the best path strictly before index k.
    prefix = [-1]
    for i, (note, score) in enumerate(ordered):
        start = note['start']
        lo = bisect_right(ends, start-.30, 0, i)
        hi = bisect_right(ends, start+.018, 0, i)
        prev = prefix[lo]
        value = scores[prev] if prev >= 0 else 0.
        for j in range(lo, hi):
            prior = ordered[j][0]
            if prior['start'] >= start-.02:
                continue
            leap = abs(note['midi']-prior['midi'])
            # A short upper ad lib can be much louder than the tune.
            cost = 0 if note['spoken'] or prior['spoken'] else .018*max(0, leap-6)
            if scores[j]-cost > value:
                value, prev = scores[j]-cost, j
        back.append(prev)
        scores.append(value+score)
        best = prefix[-1]
        prefix.append(i if scores[i] > (scores[best] if best >= 0 else 0.) else best)
    result = []
    k = prefix[-1]
    while k != -1:
        result.append(ordered[k][0])
        k = back[k]
    return result[::-1]


def _register(notes, peaks):
    """A missing fundamental is ambiguous. Require a nearby sung upper anchor.

    In particular, do not smooth an actual octave leap with evidence on both
    sides, nor promote every low note with a bright second partial.
    """
    changes = []
    if peaks is None:
        return changes
    pitches = [n['midi'] for n in notes]
    for i, n in enumerate(notes):
        p = pitches[i]
        upper = p + 12
        if n['spoken'] or p < BASE or upper-BASE >= peaks.shape[1]:
            continue
        left, right = round((n['start']+.02)*FPS), round((n['end']-.02)*FPS)
        body = peaks[left:right]
        if len(body) < 3:
            continue
        relative = body / np.maximum(body.max(axis=1)[:, None], .025)
        if np.mean(relative[:, p-BASE]) > .12 or np.mean(relative[:, upper-BASE] > .62) < .72:
            continue
        neighbors = [pitches[k] for k in (i-1, i+1) if 0 <= k < len(notes) and not notes[k]['spoken']
                     and max(n['start']-notes[k]['end'], notes[k]['start']-n['end']) < .35]
        if (not any(abs(q-upper) <= 2 for q in neighbors)
                or sum(abs(q-p) - abs(q-upper) for q in neighbors) < 6):
            continue
        changes.append(dict(noteId=n['id'], before=p, after=upper))
        n['midi'] = upper
    return changes


def _pitch_support(body, pitch):
    """Relative strength at a fundamental or either of its first two overtones."""
    relative = body / np.maximum(body.max(axis=1)[:, None], .025)
    values = relative[:, pitch-BASE]
    for interval, weight in ((12, .86), (19, .6)):
        k = pitch + interval - BASE
        if k < relative.shape[1]:
            values = np.maximum(values, weight * relative[:, k])
    return float(np.mean(values))


def _releases(notes, witnesses, contour, lead):
    """Prefer a corroborated release over carrying a note across a breath.

    Interval scheduling otherwise rewards an unsupported long proposal even
    when both decodes locate the same attack. Never invent a release from
    quietness alone: a sustained pitch in a decrescendo is still singing.
    """
    changes = []
    ordered = sorted(witnesses, key=lambda n: n['start'])
    starts = [n['start'] for n in ordered]
    t = contour['time']
    active = (contour['f0'] > 55) & (contour['activation'] >= .50)
    for n in notes:
        if n['spoken']:
            continue
        a, b = n['start'], n['end']
        near = ordered[bisect_right(starts, a-.04):bisect_right(starts, a+.04)]
        shorter = [m for m in near if not m['spoken'] and m['midi'] == n['midi']
                   and a+.10 <= m['end'] <= b-.12]
        if not shorter:
            continue
        other = max(shorter, key=lambda m: m['end'])
        cut = other['end']
        i, j, k, l = np.searchsorted(t, [a, cut, cut+.02, b-.02])
        before = lead[round(a*100):round(cut*100)]
        tail = lead[round((cut+.02)*100):round((b-.02)*100)]
        if (j <= i or t[-1] < b-.02 or l-k < 5 or not len(before) or not len(tail)
                or np.mean(active[i:j]) < .4 or np.mean(active[k:l]) > .20):
            continue
        strength = float(np.percentile(before, 70))
        if strength <= 1.e-5 or np.percentile(tail, 75) >= .23*strength:
            continue
        changes.append(dict(noteId=n['id'], witness=other['id'], before=b, after=cut))
        n['end'] = cut
    return changes


def _steady_pitches(notes, peaks, contours):
    """A held vowel may disagree with *both* discrete note proposals.

    Require two contours to agree across the interior of the event, and a
    stronger spectral peak than the printed candidate. Avoid reinterpreting
    the endpoints of slides and intentional bends as a new scale pitch.
    """
    changes = []
    if peaks is None or len(contours) != 2:
        return changes
    for index, n in enumerate(notes):
        p = n['midi']
        length = n['end'] - n['start']
        if n['spoken'] or length < .15 or not BASE <= p < BASE+peaks.shape[1]:
            continue
        # A short consonant can leave only a small voiced nucleus. Require
        # the very same pitch on both sides and never collapse the syllables.
        left, right = notes[index-1] if index else None, notes[index+1] if index+1 < len(notes) else None
        repeated = (left and right and not left['spoken'] and not right['spoken']
                    and left['midi'] == right['midi'] and abs(left['midi'] - p) >= 5
                    and max(n['start'] - left['end'], right['start'] - n['end']) < .12)
        a, b = n['start']+.16*length, n['end']-.16*length
        consensus = []
        for contour in contours:
            i,j = np.searchsorted(contour['time'], (a,b))
            f = contour['f0'][i:j]
            f = f[(contour['activation'][i:j] >= .55) & (f>55)]
            if len(f) < max(6, (.50 if repeated else .72)*(j-i)):
                break
            midi = 69+12*np.log2(f/440)
            target = int(round(float(np.median(midi))))
            if len(f) < .72*(j-i) and target != left['midi']:
                break
            if np.mean(abs(midi-target)<.48) < .75 or np.mean(abs(midi-p)<.48) > .12:
                break
            consensus.append(target)
        if len(consensus) != 2 or consensus[0] != consensus[1]:
            continue
        q = consensus[0]
        if q == p or abs(p-q) >= 12 or not BASE <= q < BASE+peaks.shape[1]:
            continue
        body = peaks[round(a*FPS):round(b*FPS)]
        if len(body) < 3:
            continue
        if _pitch_support(body, q) > max(.5, 2*_pitch_support(body, p)):
            changes.append(dict(noteId=n['id'], before=p, after=q))
            n['midi'] = q
    return changes


def _vowel_turns(notes, peaks, contours, beat):
    """Locate two distinct plateaux inside one sung vowel. Never split slides.

    Both contours must be voiced at the same time. The spectrum is checked
    in each plateau, not averaged across a transition. A new boundary is
    legato and inherits its parent event ids, never another lyric onset.
    """
    if peaks is None or len(contours) != 2 or any(len(c['time']) < 2 for c in contours):
        return notes, []
    time = contours[0]['time']
    dt = float(np.median(np.diff(time)))
    if not .001 <= dt <= .04:
        return notes, []
    def midi(c):
        x = 69 + 12 * np.log2(np.maximum(c['f0'], 1.)/440)
        return np.where((c['activation'] >= .5) & (c['f0'] > 55), x, np.nan)

    a, b = contours
    first = midi(a)
    second = np.interp(time, b['time'], midi(b), left=np.nan, right=np.nan)
    agreed = np.where(np.abs(first-second) <= .4, (first+second)/2, np.nan)
    minimum = max(.10, min(.16, beat*.18))
    def plateaux(n):
        i, j = np.searchsorted(time, (n['start'], n['end']))
        segment = agreed[i:j]
        voiced = segment[np.isfinite(segment)]
        if len(voiced) < .48 * (j-i):
            return
        for pitch in sorted({int(round(x)) for x in voiced}):
            if not BASE <= pitch < BASE + peaks.shape[1]:
                continue
            idx = np.flatnonzero(abs(segment-pitch) <= .49)
            if not len(idx):
                continue
            for run in np.split(idx, np.flatnonzero(np.diff(idx)*dt > .045)+1):
                if len(run) < .76*(run[-1]-run[0]+1):
                    # Rapid vibrato may cross this pitch every few frames
                    # after a stable vowel. Only keep its contiguous core.
                    run = max(np.split(run, np.flatnonzero(np.diff(run) > 1)+1), key=len)
                if len(run)*dt < minimum-.001:
                    continue
                # Reject the part of a slow portamento that passes through
                # a semitone bin without coming to rest there.
                m = segment[run]
                centered = run - np.mean(run)
                excursion = float(centered @ m / (centered @ centered) * (run[-1]-run[0]))
                if abs(excursion) > .60 or np.std(m) > .29 or abs(np.median(m)-pitch) > .32:
                    continue
                left, right = float(time[i+run[0]]), float(time[i+run[-1]]) + dt
                body = peaks[round(left*FPS):round(right*FPS)]
                if len(body) < 2 or _pitch_support(body, pitch) < .50:
                    continue
                yield left, right, pitch, _pitch_support(body, n['midi'])

    result, changes = [], []
    ids = {n['id'] for n in notes}
    for n in notes:
        result.append(n)
        p = n['midi']
        duration = n['end']-n['start']
        if n['spoken'] or duration < 2*minimum or not BASE <= p < BASE+peaks.shape[1]:
            continue
        spans = sorted(plateaux(n))
        # A long, independently supported destination can wobble into and
        # out of tune near the release. Those later returns to the written
        # note must neither erase an earlier turn nor spawn extra attacks.
        if len(spans) > 2 and spans[0][2] != p and all(span[2] == p for span in spans[1:]):
            if max(b[0]-a[1] for a,b in zip(spans[1:], spans[2:])) <= .10:
                spans = [spans[0], (spans[1][0], spans[-1][1], p, spans[1][3])]
        if len(spans) != 2:
            continue
        (start, exit_at, x, wx), (enter_at, end, y, wy) = spans
        held = y == p and x != p and end-enter_at >= max(.24, .35*duration)
        if (start > n['start']+.08 or (not held and end < n['end']-min(.24, .35*duration))
                or exit_at-start+end-enter_at < .55*duration):
            continue
        if x == y:
            # Two returns to the same center can fool a note decoder into
            # picking a pitch halfway between the center and its ornament.
            if 0 < abs(x-p) < 5 and max(wx, wy) < .3:
                changes.append(dict(noteId=n['id'], before=p, after=x, kind='return'))
                result[-1] = dict(n, midi=x)
            continue
        if (not 2 <= abs(x-y) <= 5 or p not in (x, y) or not -.005 <= enter_at-exit_at <= .09
                or (wx if x != p else wy) > .44):
            continue
        split = (exit_at+enter_at)/2
        target = n['id']+'-turn'
        if target in ids or min(split-n['start'], n['end']-split) < minimum-.01:
            continue
        changes.append(dict(noteId=n['id'], before=p, after=[x,y], seconds=split, kind='turn'))
        result[-1] = dict(n, end=split, midi=x, slurTo=target)
        result.append(dict(n, id=target, start=split, midi=y, withinVowel=True))
        ids.add(target)
    return result, changes


def choose_line(mix, isolated, contour, lead, backing, grid, peaks=None, mixed_contour=None):
    """Return a new line and the exact event mapping; never mutate either decode."""
    report = dict(version=VERSION, status='insufficient', withheld=[], foregroundUsed=0,
                  manualNoteEdits=0, referenceNotesUsed=False, claimsSingerIdentity=False)
    original, timing = mix
    if (not original or not isolated[0] or min(len(lead), len(backing)) < 8
            or any(n.get('lyric') or n.get('origin') != 'transcribed' for n in original)):
        return original, timing, report
    primary, alternate = _events(mix), _events(isolated)
    times = contour['time']
    voiced = (contour['f0'] > 55) & (contour['activation'] >= .5)
    pitches = np.where(voiced, 69+12*np.log2(np.maximum(1., contour['f0'])/440), np.nan)
    ref = float(np.percentile(lead, 98))
    if ref < 1.e-4 or voiced.sum() < 8 or times[-1]+.08 < primary[-1]['end']:
        return original, timing, report

    offers = []
    # A foreground estimate that disappears for the whole song must never
    # erase the primary line. Establish reliability on independent events.
    def energy(values, left, right):
        x = values[max(0, round(100*left)):round(100*right)]
        return math.sqrt(float(np.mean(x*x))+1.e-14) if x.size else 0.

    def support(n):
        a,b = np.searchsorted(times, [n['start'], n['end']])
        f = pitches[a:b]
        live = f[np.isfinite(f)]
        distance = abs(live - n['midi'])
        return (float(np.mean(distance <= .65)) if len(live) else 0., len(live)/max(1, len(f)))

    backed = sum(support(n)[0] >= .4 for n in alternate)
    if backed < min(3, len(primary)) or backed < .27*len(primary):
        return original, timing, report
    for foreground, events in ((False, primary), (True, alternate)):
        for n in events:
            a,b = n['start'],n['end']
            length = b-a
            if n['spoken']:
                if not foreground:
                    offers.append((n, 10000.))
                continue
            fit, coverage = support(n)
            level = energy(lead, a, b)
            other = energy(backing, a, b)
            if foreground:
                # Demand support in absolute register. FCPE octave errors
                # alone can never transpose a note or force a new attack.
                if length < .095 or fit < .5 or coverage < .32 or level < ref*.022:
                    continue
            elif ((level < ref*.035 or level*5 < other) and coverage < .25
                  and not any(min(b, m['end']) - max(a, m['start']) > length*.42
                              and m['midi'] == n['midi'] for m in alternate)):
                report['withheld'].append(dict(noteId=n['id'], reason='foreground_absent'))
                continue
            weight = length * (.45 + .85*fit*min(1,coverage/.65))
            # Prefer the mix on ties. A short, unsupported split should
            # not win just for explaining a few extra frames.
            if foreground:
                weight -= .027 + .055*length
            if length < .085:
                weight -= .03
            offers.append((n, weight))
    selected = _path(offers)
    selected_ids = {n['id'] for n in selected}
    spoken = {n['id'] for n in primary if n['spoken']}
    if len(selected) < .45*len(primary) or not spoken.issubset(selected_ids):
        return original, timing, {**report, 'withheld': []}
    report['foregroundUsed'] = sum(n['id'] in selected_ids for n in alternate)
    # Only merge a fragment of one continuous vowel, never two ordinary
    # repeated words. Keep the exact source ids behind the resulting note.
    joined = []
    for n in selected:
        last = joined[-1] if joined else None
        at = n['start']
        if (last and last['midi'] == n['midi'] and not (last['spoken'] or n['spoken'])
                and abs(last['end']-at) < .025 and min(last['end']-last['start'], n['end']-at) < .09
                and energy(lead, at-.018, at+.018) > .55 * max(
                    energy(lead, at-.075, at-.02), energy(lead, at+.02, at+.075))):
            last['end'] = n['end']
            last['sourceIds'] = [*last['sourceIds'], *n['sourceIds']]
        else:
            if last:
                last['end'] = min(last['end'], at)
            joined.append(dict(n))
    curves = [contour, mixed_contour] if mixed_contour else []
    report['continuousFragments'] = len(selected)-len(joined)
    report['releases'] = _releases(joined, primary+alternate, contour, lead)
    report['stableCenters'] = _steady_pitches(joined, peaks, curves)
    report['register'] = _register(joined, peaks)
    joined, report['vowelTurns'] = _vowel_turns(joined, peaks, curves, 60/grid['bpm'])
    # A new foreground path can change the evidence for an onset lag. Apply
    # one common correction only if both decodes support the same delay.
    lags = [estimate_vocal_phase(line, grid)[0] for line in (primary, alternate)]
    shift = min(lags) if abs(lags[0]-lags[1]) < .012 else 0.
    report['phaseSeconds'] = shift
    def coincides(n, times):
        i = bisect_right(times, n['start']-.04)
        return i < len(times) and times[i] <= n['start']+.04
    attacks = [sorted(n['start'] for n in line) for line in (primary, alternate)]
    def anchored(n):
        if n.get('withinVowel') or all(coincides(n, times) for times in attacks):
            return True
        fit, coverage = support(dict(n, end=min(n['end'], n['start']+.10)))
        return not n['spoken'] and fit >= .75 and coverage >= .70

    timed = [dict(n, start=n['start']-shift, end=n['end']-shift,
                  confirmedAttack=anchored(n)) for n in joined]
    notes, clock = infer_score_rhythm(timed, grid, [])
    for row, event in zip(clock, joined):
        row.update(sourceStartSeconds=event['start'], sourceEndSeconds=event['end'],
                   vocalPhaseCorrectionSeconds=shift)
    if any(row['fallback'] for row in clock):
        return original, timing, {**report, 'withheld': [], 'foregroundUsed': 0}
    for n, event in zip(notes, joined):
        if event.get('slurTo'):
            n['slurTo'] = event['slurTo']
        if n['id'] in spoken:
            n['vocalDelivery'] = 'spoken'
    report.update(status='measured', mixedNotes=len(primary), isolatedNotes=len(alternate), scoreNotes=len(notes),
                  replaced=[n['id'] for n in primary if n['id'] not in selected_ids
                            and not any(w['noteId']==n['id'] for w in report['withheld'])])
    return notes, clock, report


def _restore_line(directory, status, meter, mixed, before, isolated, report, analysis, contour, lead, beat,
                  *, isolated_contour=None):
    from .lead_phrase_review import _envelope

    missing = {w['noteId'] for w in report['withheld'] if w['reason'] == 'foreground_absent'}
    check_refrain = meter == [4, 4] and bool(report.get('replaced') or (isolated_contour and len(missing) >= 4))
    if (len(missing) < 4 and not check_refrain) or not contour:
        return before
    status.check_cancelled()
    recording = directory / 'analysis.wav'
    if not recording.is_file():
        recording = directory / 'original.wav'
    inputs = [_envelope(path) for path in (directory / 'stem-vocals.wav', recording)]
    if not all(item and item[1] == .01 for item in inputs):
        return before
    levels = (lead, inputs[0][0], inputs[1][0], beat)
    try:
        notes, clock, recovery = recover_phrases(
            mixed, before, missing, contour, *levels, stereo_path=directory / 'stem-vocals.wav',
            check=status.check_cancelled)
    except (ValueError, KeyError, TypeError, IndexError):
        logging.exception('Insufficient evidence to restore phrases')
        return before
    passages = []
    if check_refrain:
        status.check_cancelled()
        partner = None
        if isolated_contour:
            try:
                partner = backing_contour(directory)
            except (OSError, ValueError, KeyError, TypeError):
                logging.warning('Partner contour unavailable, preserving decoded syllable pitches')
        try:
            notes, clock, passages = reconcile_refrain(
                mixed, (notes, clock), isolated, read_json(directory/'backing/raw.json')['events'],
                contour, *levels, protected={e['noteId'] for e in recovery['events']},
                isolated_contour=isolated_contour, backing_contour=partner,
                stereo_path=directory/'stem-vocals.wav')
        except (ValueError, KeyError, TypeError, IndexError, OSError):
            logging.exception('Unable to corroborate repeated vocal passages')
    if passages:
        report['refrainSwitches'] = passages
        verified = {e['noteId']: e for e in recovery['events']}
        verified.update((e['noteId'], e) for row in passages for e in row['events'])
        recovery['events'] = [verified[n['id']] for n in notes if n['id'] in verified]
        recovery['phrases'].extend({k: v for k, v in row.items() if k not in ('events', 'displaced')}
                                   | {'noteCount': len(row['events'])} for row in passages)
        recovery['phrases'].sort(key=lambda row: row['startSeconds'])
    report['phraseRecovery'] = recovery
    recovered = {row['noteId'] for row in recovery['events']}
    if recovered:
        report['withheldBeforeRecovery'] = report['withheld']
        report['withheld'] = [w for w in report['withheld'] if w['noteId'] not in recovered]
        report['scoreNotes'] = len(notes)
        quality = analysis['quality']
        quality.update(leadRecoveryVersion=recovery['version'], leadRecoveredNotes=len(recovered),
                       leadRecoveredPhrases=len(recovery['phrases']))
        if passages:
            old_ids = {n['id'] for n in before[0]}
            new_ids = {n['id'] for n in notes}
            quality.update(leadAddedNotes=len(new_ids-old_ids), leadRemovedNotes=len(old_ids-new_ids),
                           leadRevalidatedNotes=len(recovered & old_ids))
            report['foregroundUsedBeforeRecovery'] = report['foregroundUsed']
            report['foregroundUsed'] = sum(n['id'] in new_ids for n in isolated[0])
            report['replaced'] = [key for key in report['replaced'] if key not in new_ids]
            analysis['transforms'].append(
                f"根据前后重复乐句重新选择主线，核对 {len(recovered)} 个音。"
                f"换入 {len(new_ids-old_ids)} 个起音，换出 {len(old_ids-new_ids)} 个。分轨归属仍可按句校对。")
            crossed = sum('beforeCrossingMidi' in e for row in passages for e in row['events'])
            if crossed:
                analysis['transforms'].append(f"加花与重复句同时出现，按本次总人声的音高复核并调整 {crossed} 个音。")
        else:
            analysis['transforms'].append(
                f"从总人声找回 {len(recovery['phrases'])} 段主唱候选，共 {len(recovered)} 个音。"
                "保留原起止与音高，分轨归属仍可按句校对。")
    return notes, clock


def resolve_foreground(directory, project, request, status):
    """Use the same checked branch decode for recognition and opt-in comparison."""
    from . import branch_score_review as branch
    from .lead_phrase_review import _envelope, mixed_vocal_contour
    from .separator_stems import file_sha256

    info = project['source'].get('analysis', {})
    lead = next((p for p in project['parts'] if p['id'] == 'game-vocals' and p['role'] == 'lead'), None)
    if (not lead or (request.get('lyrics_lrc') or '').strip() or request.get('quality') == 'raw'
            or info.get('leadOwnership') or info.get('confirmedBranchPhrases')
            or request.get('verification', 'full') != 'full'
            or info.get('backingHarmony', {}).get('status') != 'complete'):
        return branch.attach(directory, project, request, status)
    decoded = branch.recognize(directory, project, request, status)
    current = decoded if request.get('branch_scores') is True else project
    result = copy.deepcopy(current)
    analysis = result['source']['analysis']
    try:
        if decoded['source']['analysis'][branch.FIELD].get('status') != 'ready':
            raise ValueError('Unverified vocal branch')
        status.check_cancelled()
        folder = directory / 'branch-scores'
        alt = read_json(folder / 'notation.json')
        contour_path = folder / 'vocals-fcpe.npz'
        if file_sha256(contour_path) != alt['contourSha256']:
            raise ValueError('Mismatched foreground contour')
        score = read_json(directory/'game/score-evidence.json')
        with np.load(contour_path, allow_pickle=False) as stored:
            contour = {key: stored[key] for key in ('time', 'f0', 'activation')}
        mixed_contour = mixed_vocal_contour(directory)
        levels = [_envelope(directory / f'stem-{role}.wav') for role in ('lead', 'backing')]
        if any(not item or item[1] != .01 for item in levels):
            raise ValueError('Missing foreground energy clock')
        peaks = _spectrum(samples(directory/'stem-lead.wav', RATE, status.check_cancelled), status.check_cancelled)
        notes, clock, report = choose_line(
            (lead['notes'], score['details']['timing']), (alt['notes'], alt['details']['timing']),
            contour, levels[0][0], levels[1][0], info['rhythm'], peaks, mixed_contour)
        status.check_cancelled()
        if report['status'] != 'measured':
            analysis['quality']['foregroundStatus'] = 'insufficient'
            result['source']['warnings'].append('分离主唱的音高依据不足，沿用总人声主旋律。')
            return result
        notes, clock = _restore_line(directory, status, project.get('timeSignature'),
                                     (lead['notes'], score['details']['timing']), (notes, clock),
                                     (alt['notes'], alt['details']['timing']), report, analysis,
                                     mixed_contour, levels[0][0], 60/info['rhythm']['bpm'],
                                     isolated_contour=contour if request.get('mode') == 'arrangement' else None)
        restored = {e['noteId'] for e in report.get('phraseRecovery', {}).get('events', [])}
        notes, narration = mark_narration(notes, clock, 60/info['rhythm']['bpm'], directory,
                                          status.check_cancelled, mixed_contour,
                                          protected=restored)
        if narration:
            report['narration'] = narration
            count = sum(len(row['noteIds']) for row in narration)
            analysis['transforms'].append(
                f"识别到 {len(narration)} 段独立口播，另有 {count} 个音改记为念白。"
                "保留原音高和时值，可在属性中切回按音高唱。")
        status.check_cancelled()
        if request.get('mode') == 'arrangement':
            from . import masked_delivery, vocal_calls
            from .group_response import group_entries
            harmony = next((p['notes'] for p in result['parts'] if p['id'] == 'harmony-backing'), [])
            backing = decoded['source']['analysis'][branch.FIELD].get('backing', [])
            try:
                notes, spoken = masked_delivery.reconcile(directory, notes, clock, alt, contour,
                                                           mixed_contour, backing, restored)
            except Cancelled:
                raise
            except (OSError, ValueError, KeyError, TypeError, IndexError):
                logging.exception('Overlapping speech evidence unavailable')
                report['maskedDelivery'] = {'status': 'unavailable'}
            else:
                if spoken:
                    report['maskedDelivery'] = {'status': 'measured', 'phrases': spoken}
                    analysis['transforms'].append(
                        f"有 {len(spoken)} 处念白与唱音重叠。念白保留原始音高，可在属性中切回按音高唱。")
            from . import vocal_syllables
            try:
                revised = vocal_syllables.refine(
                    directory, notes, clock, info['rhythm'], project.get('timeSignature'), mixed_contour,
                    contour, report, decoded['source']['analysis'][branch.FIELD], status.check_cancelled,
                    isolated=(alt['notes'], alt['details']['timing']))
            except Cancelled:
                raise
            except (ValueError, OSError, KeyError, TypeError, IndexError):
                logging.exception('Syllable evidence unavailable')
                report['syllables'] = {'status': 'unavailable'}
            else:
                if revised:
                    notes, clock, opening, updates = revised
                    report.update(updates)
                    quality = analysis['quality']
                    measured = report['syllables']
                    if 'sungPhrasing' in updates:
                        sung = updates['sungPhrasing']
                        quality.update(sungPhrasingVersion=sung['version'], sungPhraseChanges=len(sung['moves']))
                        analysis['transforms'].append('核对主唱字头、连唱和滑音，保留原始识别与录音起止。')
                    quality.update(syllableVersion=vocal_syllables.VERSION, syllableChanges=len(measured['changes']),
                                   syllableAddedNotes=measured['added'], syllableRemovedNotes=len(measured['displaced']),
                                   openingNotes=len(opening))
                    if 'phraseRecovery' in updates:
                        quality.update(leadRecoveredNotes=len(updates['phraseRecovery']['events']),
                                       leadRecoveredPhrases=len(updates['phraseRecovery']['phrases']))
                    analysis['transforms'].append('按总人声和主唱分轨共同支持的字头与收音核对主旋律。'
                        if measured['path'] == 'foreground' else '用总人声和两个分轨中的起音、音高变化与重复乐句核对连唱和短音。')
                    if opening:
                        intro = dict(lead, id=vocal_syllables.OPENING, name='前奏 · 循环声线',
                                     shortName='Intro', role='harmony', color='#508682', notes=opening)
                        # There is no separately isolated recording of this figure.
                        intro.pop('stemUrl', None)
                        result['parts'].append(intro)
                        analysis['transforms'].append('前奏反复出现的独立声线另列一轨，保留原来的音高与节奏。')
                        if measured.get('openingPulses') and harmony:
                            from .vocal_layers import _anchors
                            analysis['openingRhythm'] = dict(
                                version='opening-rhythm-1', backingPartId='harmony-backing', bpm=info['rhythm']['bpm'],
                                offsetSeconds=info['rhythm']['offsetSeconds'], until=notes[0]['start'],
                                opening=_anchors(opening, 0, notes[0]['start']),
                                backing=_anchors(harmony, 0, notes[0]['start']),
                                pulses=measured['openingPulses'])
                    texture = measured.get('openingTexture')
                    if texture and harmony:
                        from .vocal_layers import _anchors
                        analysis['openingTexture'] = dict(
                            version='exposed-loop-1', backingPartId='harmony-backing', bpm=info['rhythm']['bpm'],
                            offsetSeconds=info['rhythm']['offsetSeconds'],
                            backing=_anchors(harmony, 0, texture['end']), **texture)
            # A separator can put two voices in the same branch. Resolve
            # the register *before* generating any dependent note anchors.
            from . import vocal_registers
            try:
                regions = vocal_registers.measure(directory/'stem-vocals.wav', directory/'analysis.wav',
                                                  notes+backing, info['rhythm'], status.check_cancelled,
                                                  contour=contour)
                notes, clock, registers = vocal_registers.align_entrances(
                    notes, clock, info['rhythm'], regions, backing, (lead['notes'], score['details']['timing']), report)
                if (mixed_contour and report.get('manualNoteEdits') == 0 and report.get('referenceNotesUsed') is False
                        and report.get('syllables', {}).get('path') == 'foreground'):
                    try:
                        notes = vocal_registers.short_replies(
                            directory, notes, clock, mixed_contour, registers, status.check_cancelled,
                            report.get('refrainSwitches', ()))
                    except Cancelled:
                        raise
                    except (OSError, ValueError, RuntimeError):
                        logging.exception('No short-answer evidence, keeping the prior register')
                vocal_registers.record(report, registers)
                analysis['quality']['stereoRegisterVersion'] = registers['version']
                if registers.get('entrances'):
                    analysis['transforms'].append(
                        f"根据总人声、伴唱起点与原唱连续的主声，找回 {len(registers['entrances'])} 处被截掉的主唱字头。")
                candidates = len(registers['pairs']) + len(registers.get('shortReplies', []))
                if candidates:
                    analysis['transforms'].append(
                        f"从原唱和立体声人声核对到 {candidates} 处八度叠唱候选，"
                        f"重新判定 {len(registers['changes'])} 个主唱音的音区。请对照原唱确认主次。")
            except Cancelled:
                raise
            except (OSError, ValueError, KeyError, RuntimeError, TypeError, IndexError):
                logging.exception('Stereo register evidence unavailable')
                report['stereoRegisters'] = {'status': 'unavailable'}
            status.check_cancelled()
            from . import sung_phrasing
            try:
                phrased = sung_phrasing.refine(directory, notes, clock, info['rhythm'], project.get('timeSignature'),
                                              mixed_contour, contour, report, decoded['source']['analysis'][branch.FIELD],
                                              status.check_cancelled)
            except Cancelled:
                raise
            except (ValueError, OSError, TypeError, KeyError, IndexError):
                logging.exception('Elastic phrasing evidence unavailable')
                report['sungPhrasing'] = {'status': 'unavailable'}
            else:
                if phrased:
                    notes, clock, decisions = phrased
                    report.update(sungPhrasing=decisions, scoreNotes=len(notes))
                    analysis['quality'].update(sungPhrasingVersion=sung_phrasing.VERSION,
                                               sungPhraseChanges=len(decisions['moves']))
                    analysis['transforms'].append('按人声的起音、元音落点和同段节拍核对连音，保留原始识别与两套时钟。')
            if report.get('stereoRegisters', {}).get('shortReplies'):
                from .vocal_retake import split_pickups, split_unisons
                try:
                    unisons = split_unisons(directory, notes, clock, report, backing, status.check_cancelled)
                except Cancelled:
                    raise
                except (ValueError, OSError, RuntimeError, KeyError, TypeError, IndexError):
                    logging.exception('Repeated consonant evidence unavailable')
                else:
                    if unisons:
                        notes, clock, edges, carried = unisons
                        report['stereoRegisters']['unisonAttacks'] = edges
                        report.update(carried, scoreNotes=len(notes))
                        analysis['transforms'].append('结合原唱和分轨，在持续同音里分出重复歌词的起音。')
                try:
                    split = split_pickups(directory, notes, clock, report, mixed_contour, contour, status.check_cancelled)
                except Cancelled:
                    raise
                except (ValueError, OSError, RuntimeError, KeyError, TypeError, IndexError):
                    logging.exception('Concurrent pickup evidence unavailable')
                else:
                    if split:
                        notes, clock, pickups, carried = split
                        report['stereoRegisters']['pickups'] = pickups
                        report.update(carried, scoreNotes=len(notes))
                        if 'phraseRecovery' in carried:
                            analysis['quality'].update(leadRecoveredNotes=len(carried['phraseRecovery']['events']),
                                                       leadRecoveredPhrases=len(carried['phraseRecovery']['phrases']))
                        analysis['transforms'].append('原唱长音下还有另一条接唱，分开保留两条线供听校。')
            from . import sung_returns
            try:
                checked = sung_returns.review(directory, notes, clock, info['rhythm'], mixed_contour, contour,
                                              report, decoded['source']['analysis'][branch.FIELD],
                                              status.check_cancelled)
            except Cancelled:
                raise
            except (OSError, ValueError, RuntimeError, TypeError, KeyError, IndexError):
                logging.exception('No return evidence, keeping the current lead line')
                report['sungReturns'] = {'status': 'unavailable'}
            else:
                if checked:
                    notes, clock, receipt = checked
                    report.update(receipt)
                    revisions = receipt['sungReturns']
                    if 'phraseRecovery' in receipt:
                        recovery = receipt['phraseRecovery']
                        analysis['quality'].update(leadRecoveryVersion=recovery['version'],
                                                   leadRecoveredNotes=len(recovery['events']),
                                                   leadRecoveredPhrases=len(recovery['phrases']))
                    changes = sum(len(revisions[key]) for key in ('responses', 'syllables', 'landings'))
                    if changes:
                        analysis['quality'].update(sungReturnChanges=changes)
                        analysis['transforms'].append('结合原唱字头与重复乐句核对连唱和接唱，保留每处修改前的识别结果。')
            status.check_cancelled()
            try:
                # Never fill a withheld attack. Check both decodes, including
                # the one which did not win the foreground path.
                occupied = [*score['details']['timing'], *alt['details']['timing']]
                occupied.extend(dict(sourceStartSeconds=n['sourceStartMs']/1000,
                                     sourceEndSeconds=n['sourceEndMs']/1000) for n in backing)
                notes, clock, calls = vocal_calls.recover_calls(
                    notes, clock, info['rhythm'], contour, mixed_contour, peaks, occupied)
            except (ValueError, KeyError, TypeError, IndexError):
                logging.exception('Ungated vocal evidence unavailable')
            else:
                if calls:
                    report['spokenCalls'] = calls
                    report['scoreNotes'] = len(notes)
                    analysis['transforms'].append(
                        f"总人声与主唱分轨里另有 {len(calls)} 处独立滑落或扬起的声音，"
                        "暂记为节奏念白。请听原唱核对。")
            try:
                groups = group_entries(notes, clock, harmony, directory/'stem-vocals.wav', levels[1][0],
                                       60/info['rhythm']['bpm'], status.check_cancelled)
            except (ValueError, OSError, RuntimeError, KeyError, TypeError):
                logging.exception('Group response evidence unavailable')
            else:
                if groups:
                    analysis['groupResponses'] = groups
                    report['groupResponses'] = groups
        # Keep the mixed notation, original events, and both stems. All
        # subsequent anchors and review queues must reference the winning path.
        evidence = read_json(directory/'quality-evidence.json')
        evidence['foregroundPath'] = {**report, 'mixedNotesBefore': lead['notes']}
        evidence['mixedSingingScore'] = score
        summary = {**score['summary'], 'scoreNotes': len(notes), 'foregroundVersion': VERSION}
        if (narration or report.get('maskedDelivery', {}).get('phrases') or report.get('spokenCalls')
                or report.get('syllables', {}).get('changes')):
            summary['spokenNotes'] = sum(n.get('vocalDelivery') == 'spoken' for n in notes)
        updated = {'summary': summary, 'details': {**score['details'], 'timing': clock,
                   'vocalPhase': {'applied': bool(report['phaseSeconds']), 'method': VERSION,
                                  'phaseSeconds': report['phaseSeconds']}, 'foregroundPath': report}}
        evidence['game'] = updated
        atomic_json(directory/'quality-evidence.json', evidence)
        atomic_json(directory/'game/score-evidence.json', updated)
        selected = next(p for p in result['parts'] if p['id'] == lead['id'])
        selected.update(name='主旋律候选 · 联合听辨', notes=notes)
        analysis['game'] = summary
        result['measures'] = max(result['measures'], math.ceil(max(n['start']+n['duration'] for n in notes)/4))
        analysis['quality'].update(foregroundStatus='measured', foregroundVersion=VERSION,
                                   foregroundNotes=report['foregroundUsed'],
                                   foregroundWithheld=len(report['withheld']))
        analysis['transforms'].append('总人声与分离主唱分别识谱，按发声、音高和前后连接选择单线。保留原始候选。')
        result['source']['warnings'].append('分离主唱可能含叠唱、和声或乐器。主旋律归属与转音仍需听校。')
    except Cancelled:
        raise
    except (ValueError, OSError, KeyError, TypeError, IndexError):
        logging.exception('Foreground reconciliation unavailable')
        # Discard staged claims about a line that never made it into the
        # score, including any restored phrases and octave reassignments.
        result = copy.deepcopy(current)
        result['source']['analysis']['quality']['foregroundStatus'] = 'unavailable'
        result['source']['warnings'].append('主唱分轨核对未完成，保留总人声主旋律。')
    return result
