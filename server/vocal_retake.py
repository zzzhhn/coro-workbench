"""Verify a returning register through an overlapping ad lib.

Some recordings reuse a sung take in a different balance. A matching tune
or beat is not enough: require one sample offset at which the *upper*
partials agree in both the original and the vocals, without a corresponding
match of the low carrier. Independently performed returns stay untouched.
"""
from __future__ import annotations

import numpy as np
from scipy.fft import rfft
from scipy.signal import butter, correlate, sosfilt

from .refrain import RELAY_VERSION


def _centre(reader, first, length):
    if first < 0 or first+length > reader.frames:
        return None
    reader.seek(first)
    signal = reader.read(length, dtype='float32', always_2d=True).mean(axis=1)
    if len(signal) == length and np.isfinite(signal).all():
        return signal


def _offset(voice, first, other, size):
    """Align consonants and upper partials once, never per note or pitch."""
    rate = voice.samplerate
    pad = round(.075*rate)
    a = _centre(voice, first, size)
    b = _centre(voice, other-pad, size+2*pad)
    if a is None or b is None:
        return
    filt = butter(3, (1500, 4800), btype='bandpass', fs=rate, output='sos')
    x, y = sosfilt(filt, a), sosfilt(filt, b)
    energy = np.r_[0., np.cumsum(y*y)]
    norm = (energy[size:]-energy[:-size])*np.dot(x, x)
    corr = correlate(y, x, mode='valid')/np.sqrt(np.maximum(norm, 1.e-12))
    peak = int(corr.argmax())
    if .35 <= corr[peak] and 0 < peak < 2*pad:
        return other-first+peak-pad


def _shared(reader, first, delta, length, hz, *, vocal):
    """Signed local coherence at each harmonic, with the same lag for all."""
    rate = reader.samplerate
    hop, size = round(.01*rate), 2*round(.08*rate)
    count = round(length/hop)
    fft = 1 << (2*size-1).bit_length()
    bins = np.arange(fft//2+1)*rate/fft
    bands = [abs(bins-h) < max(14., .04*h) for h in hz*np.arange(1, 7)]
    views, levels = [], []
    valid = np.ones(count, dtype=bool)
    window = np.hanning(size).astype(np.float32)
    for onset in (first, first+delta):
        x = _centre(reader, onset-size//2, size+(count-1)*hop)
        if x is None:
            return
        slices = np.lib.stride_tricks.sliding_window_view(x, size)[::hop]
        spec = rfft(slices*window, fft, workers=1)
        selected = [spec[:, mask] for mask in bands]
        level = abs(spec).max(axis=1)
        valid &= level > .0005*size
        if vocal:
            low, high = [abs(b).max(axis=1) for b in selected[:2]]
            valid &= (high > .2*level) & (high > .5*low)
        views.append(selected)
        levels.append(level)
    shared = []
    for partial, (x, y) in enumerate(zip(*views), start=1):
        denom = np.linalg.norm(x, axis=1)*np.linalg.norm(y, axis=1)
        # Do not treat a phase match in a nearly empty bin as a partial.
        # Test the low carrier conservatively even if one of its harmonics
        # is faint, since this is evidence against the octave correction.
        matched = (x*y.conj()).real.sum(axis=1) > .35*np.maximum(denom, 1.e-6)
        if partial % 2 == 0:
            floor = .045 if vocal else .01
            matched &= (abs(x).max(axis=1) > floor*levels[0]) & (abs(y).max(axis=1) > floor*levels[1])
        shared.append(matched)
    return valid, np.stack(shared)


def _support(voice, original, start, stop, midi, delta):
    rate = voice.samplerate
    first, span = round(start*rate), round((stop-start)*rate)
    if not .09*rate <= span <= rate:
        return
    hz = 440*2**((midi-69)/12)
    a = _shared(voice, first, delta, span, hz, vocal=True)
    b = _shared(original, first, delta, span, hz, vocal=False)
    if a is None or b is None:
        return
    f, g, third, fourth, _, sixth = a[1] & b[1]
    high = a[0] & b[0] & g
    # Reject a copy of the lower carrier, including a bright second harmonic.
    return np.array([high.mean(), (high & (fourth | sixth)).mean(), (f & third).mean()])


def _confirmed(values):
    if not values or any(v is None for v in values):
        return False
    high, series, low = np.stack(values).T
    return bool(high.min() >= .25 and high.mean() > .45 and series.mean() > .3 and low.mean() < .25)


def _same_voice(voice, original, events, check):
    rate = voice.samplerate
    a, b, _ = events[0]
    first, other = round(a['sourceStartSeconds']*rate), round(b['sourceStartSeconds']*rate)
    end = min(round(row['sourceEndSeconds']*rate)-origin
              for row, origin in zip(events[-1][:2], (first, other)))
    if original.samplerate != rate or rate < 11025 or not rate <= end <= 6*rate:
        return
    delta = _offset(voice, first, other, end)
    if delta is None:
        return
    verified = []
    for a, b, pitch in events:
        check()
        left = max(a['sourceStartSeconds'], b['sourceStartSeconds']-delta/rate)
        stop = min(a['sourceEndSeconds'], b['sourceEndSeconds']-delta/rate)
        verified.append(_support(voice, original, left, stop, pitch, delta))
    if _confirmed(verified):
        return dict(offsetSamples=delta, sampleRate=rate, support=np.round(verified, 3).tolist())


def _later_drops(notes, timing, after, until, peer_end, delta, allowed, voice, original, check):
    """Follow the verified take only within the two observed refrain windows.

    Look for a broken octave between nearby pitches, including an entire
    notated turn. Never move a single endpoint or force the whole refrain
    into one register. Every new vowel needs its own waveform witness.
    """
    i = after+1
    while i < len(notes)-1:
        prior, n = notes[i-1:i+1]
        prev = timing[prior['id']]['sourceEndSeconds']
        if prev >= until:
            break
        if (not 8 <= prior['midi']-n['midi'] <= 16 or not allowed(prior)
                or timing[n['id']]['sourceStartSeconds']-prev > .12):
            i += 1
            continue
        # A single correctly decoded syllable can be sandwiched
        # between two octave slips. Keep that syllable in its own octave
        # and resolve the surrounding line as one decision.
        line = [n]
        j = i+1
        while j < len(notes):
            k, h = notes[j-1:j+1]
            rest = timing[h['id']]['sourceStartSeconds']-timing[k['id']]['sourceEndSeconds']
            if rest > .2:
                break
            if abs(h['midi']-line[-1]['midi']) <= 5:
                line.append(h)
            elif abs(h['midi']-line[-1]['midi']-12) <= 5:
                if j+1 == len(notes) or not allowed(h) or not 8 <= h['midi']-notes[j+1]['midi'] <= 16:
                    break
            else:
                line = []
                break
            j += 1
        i = j
        if (not 2 <= len(line) <= 12 or timing[line[-1]['id']]['sourceEndSeconds'] > until+.015
                or timing[line[-1]['id']]['sourceStartSeconds'] >= peer_end):
            continue
        keys = {n['id'] for n in line}
        if any(not allowed(n, keys) or not 40 <= n['midi'] <= 65 for n in line):
            continue
        votes = []
        for n in line:
            check()
            t = timing[n['id']]
            votes.append(_support(voice, original, t['sourceStartSeconds'],
                                  min(t['sourceEndSeconds'], peer_end), n['midi'], delta))
        if _confirmed(votes):
            yield dict(notes=[n['id'] for n in line], offsetSamples=delta, sampleRate=voice.samplerate,
                       support=np.round(votes, 3).tolist())


def confirmed_returns(notes, timing, proofs, switches, allowed, voice, original, check):
    """Only examine pairs that the two decodes had already linked both ways."""
    positions = {n['id']: i for i, n in enumerate(notes)}
    relays = [s for s in switches if s.get('method') == RELAY_VERSION]
    onsets = np.array([timing[n['id']]['sourceStartSeconds'] for n in notes])
    for proof in proofs:
        start = onsets[positions[proof['notes'][0]]]
        for relay in relays:
            if abs(start-relay['startSeconds']) > .04:
                continue
            other = relay['witnessSeconds']
            second = next((e for e in relays if abs(e['witnessSeconds']-start) < .04
                           and e['startSeconds']-.01 <= other < e['endSeconds']), None)
            if abs(start-other) < 6 or second is None:
                continue
            i = int(np.argmin(abs(onsets-other)))
            target = notes[i:i+len(proof['notes'])]
            if len(target) != len(proof['notes']) or abs(onsets[i]-other) > .04:
                continue
            events = []
            for key, current in zip(proof['notes'], target):
                a, b = timing[key], timing[current['id']]
                if (not allowed(current) or current['midi'] != notes[positions[key]]['midi']
                        or abs((b['sourceStartSeconds']-a['sourceStartSeconds']) - (other-start)) > .1):
                    break
                events.append((a, b, current['midi']))
            else:
                passed = _same_voice(voice, original, events, check)
                if passed:
                    delta = passed['offsetSamples']
                    windows = [(relay['startSeconds'], relay['endSeconds'], delta),
                               (second['startSeconds'], second['endSeconds'], -delta)]
                    yield dict(passed, witness=proof['notes'], notes=[n['id'] for n in target], windows=windows)
                    for tail, here, there, lag in ((proof['notes'][-1], relay, second, delta),
                                                  (target[-1]['id'], second, relay, -delta)):
                        yield from _later_drops(notes, timing, positions[tail], here['endSeconds'],
                                                there['endSeconds']-lag/voice.samplerate, lag,
                                                allowed, voice, original, check)


def _two_lines(voice, original, pickup, timing, midi, contours):
    """The same frames must support the returning vowel and the pickup."""
    from .backing_spectrum import FPS, pitch_at
    from .vocal_registers import _peaks, _slices

    mix, lead, partner = contours
    rate = voice.samplerate
    if voice.channels != 2 or original.channels != 2 or original.samplerate != rate:
        return
    hop = round(rate/FPS)
    size = 4*hop
    fft = 1 << (size*2-1).bit_length()
    result = []
    for n in pickup:
        row = timing[n['id']]
        start, stop = row['sourceStartSeconds'], row['sourceEndSeconds']
        count = round((stop-start)*FPS)
        first = round(start*rate) - size//2
        if (first < 0 or count < 4 or first+size+(count-1)*hop > min(original.frames, voice.frames)):
            return
        x = [_slices(f, first, size, hop, count, fft) for f in (voice, original)]
        t = start + np.arange(count)/FPS

        def present(p):
            mid, _, _, _, seen, level = _peaks(*x, np.arange(count), np.full(count, p), fft/rate)
            return (seen[:, 0] & (mid[:, 0] > .2*level) & (level > 1.e-3)
                    & np.any(seen[:, 1:4] & (mid[:, 1:4] > .05*level[:, None]), axis=1))

        held = present(midi)
        heard = present(n['midi']) & (abs(pitch_at(mix, t)-n['midi']) < .75) & (abs(pitch_at(lead, t)-n['midi']) < .75)
        paired = held & heard
        if (held.mean() < .8 or not held[-1] or paired.sum() < 3
                or not (paired & (abs(pitch_at(partner, t)-midi) < .75)).any()):
            return
        result.append(dict(id=n['id'], start=n['start'], midi=n['midi'], duration=n['duration'],
                           sourceStartMs=round(start*1000), sourceEndMs=round(stop*1000),
                           supportFrames=int(heard.sum()), pairedFrames=int(paired.sum())))
    return result


def split_pickups(directory, notes, clock, report, mixed, lead, check):
    """A real pickup over an ongoing high note belongs to a second singer.

    Keep both attacks, their original clocks and the unchanged first singer.
    A rest or the pitch in a previous rendition can never lengthen a note.
    """
    import soundfile as sf
    from .backing_spectrum import backing_contour
    from .lead_recovery import _rows
    from .vocal_registers import _plain
    from .vocal_syllables import _receipts

    returns = [p for p in report.get('stereoRegisters', {}).get('shortReplies', []) if p.get('witness')]
    if not returns or not _rows((notes, clock)):
        return
    timing = {c['noteId']: c for c in clock}
    positions = {n['id']: i for i, n in enumerate(notes)}
    blocked = {n.get(k) for n in notes for k in ('slurTo', 'tieTo')}
    partner = backing_contour(directory)
    side, remove, held, durations = [], set(), {}, {}
    for proof in returns:
        check()
        end = positions[proof['notes'][0]]
        high = notes[end]
        i = end-1
        while i >= 0 and 4 <= high['midi']-notes[i]['midi'] <= 11:
            i -= 1
        if i < 0 or not 1 <= end-i-1 <= 3 or i in held or any(k in remove for k in range(i, end)):
            continue
        anchor = notes[i]
        span = notes[i:end+1]
        if (anchor['midi'] != high['midi'] or anchor['duration'] < 1.5
                or high['start'] - notes[i+1]['start'] > 1.5
                or any(not _plain(n, blocked) or n.get('locked') or n.get('sourceTuplet') or n.get('tuplet')
                       or timing[n['id']].get('wordId') is not None for n in span)
                or any(a['start']+a['duration'] != b['start'] or
                       abs(timing[a['id']]['sourceEndSeconds']-timing[b['id']]['sourceStartSeconds']) > .01
                       for a, b in zip(span, span[1:]))):
            continue
        with (sf.SoundFile(directory/'stem-vocals.wav') as voice,
              sf.SoundFile(directory/'analysis.wav') as original):
            layers = _two_lines(voice, original, span[1:-1], timing, high['midi'], (mixed, lead, partner))
        if not layers:
            continue
        prior, arrival = timing[anchor['id']], timing[high['id']]
        held[i] = dict(anchor, duration=high['start']-anchor['start'])
        durations[i] = dict(prior, sourceEndSeconds=arrival['sourceStartSeconds'],
                            scoreEndSeconds=arrival['scoreStartSeconds'], releaseEvidence='spectral')
        side.append(dict(held=held[i], notes=layers, before=span[:-1],
                         clocks=[timing[n['id']] for n in span[:-1]]))
        remove.update(range(i+1, end))
    if not side:
        return
    out = [held.get(i, n) for i, n in enumerate(notes) if i not in remove]
    times = [durations.get(i, timing[n['id']]) for i, n in enumerate(notes) if i not in remove]
    if _rows((out, times)):
        carried = _receipts(report, {n['id']: n for n in notes}, timing, out, times, {})
        return out, times, side, carried


def _same_pitch_breaks(rows, backing, receipts, check, voice, original, blocked):
    """A second decoder can hear a consonant while following a different part.

    Its boundaries, not its pitches, may corroborate articulation within a
    long unison. Require independent support for the sustained pitch on
    both sides, at the established delay. Do not imitate a refrain's rhythm.
    """
    from .vocal_registers import _plain

    def plain(row):
        n = row['note']
        return (_plain(n, blocked) and row['clock'].get('wordId') is None
                and not any(n.get(k) for k in ('locked', 'tuplet', 'sourceTuplet')))

    seen = set()
    for proof in receipts:
        if not proof.get('witness') or proof.get('sampleRate') != voice.samplerate:
            continue
        for first, last, lag in proof.get('windows', []):
            offset = lag/voice.samplerate
            for row in rows:
                a, b, midi = row['start'], row['end'], row['midi']
                if (not first <= a < b <= last or not .32 <= b-a <= 1 or not 54 <= midi <= 80
                        or row['note']['duration'] < .75 or not plain(row) or row['note']['id'] in seen):
                    continue
                check()
                local = [n for n in backing if a-.04 <= n['sourceStartMs']/1000 < b-.04]
                if len(local) != 2 or any(n.get('vocalDelivery') for n in local):
                    continue
                one, two = local
                at = two['sourceStartMs']/1000
                written = two['start']
                if (abs(one['sourceStartMs']/1000-a) > .04 or abs(two['sourceEndMs']/1000-b) > .04
                        or abs(one['sourceEndMs']/1000-at) > .025 or one['midi'] != midi
                        or not 1 <= abs(two['midi']-midi) <= 7 or min(at-a, b-at) < .125
                        or one['start'] != row['note']['start'] or one['start']+one['duration'] != written
                        or not row['note']['start']+.25 <= written <= row['stop']-.25 or written*4 % 1):
                    continue
                peers = [r for r in rows if a+offset-.05 <= r['start'] < b+offset-.05]
                if (len(peers) != 2 or any(r['midi'] != midi or not plain(r) for r in peers)
                        or abs(peers[0]['start']-a-offset) > .04 or abs(peers[1]['start']-at-offset) > .04
                        or abs(peers[0]['end']-at-offset) > .04 or abs(peers[1]['end']-b-offset) > .04):
                    continue
                support = [_support(voice, original, left, right, midi-12, lag)
                           for left, right in ((a, at), (at, b))]
                if _confirmed(support):
                    seen.add(row['note']['id'])
                    yield row, two, dict(witness=[r['note']['id'] for r in peers],
                                         offsetSamples=lag, support=np.round(support, 3).tolist())


def split_unisons(directory, notes, clock, report, backing, check):
    import soundfile as sf
    from .lead_recovery import _rows
    from .vocal_syllables import _receipts

    receipts = report.get('stereoRegisters', {}).get('shortReplies', [])
    rows = _rows((notes, clock))
    if not rows or not any(p.get('windows') for p in receipts):
        return
    linked = {n.get(k) for n in notes for k in ('slurTo', 'tieTo')}
    by_id = {n['id']: n for n in notes}
    timing = {t['noteId']: t for t in clock}
    changes = {}
    with sf.SoundFile(directory/'stem-vocals.wav') as vocal, sf.SoundFile(directory/'analysis.wav') as original:
        for row, onset, evidence in _same_pitch_breaks(rows, backing, receipts, check, vocal, original, linked):
            n, t = row['note'], row['clock']
            when = onset['start']
            cut = t['scoreStartSeconds']+(t['scoreEndSeconds']-t['scoreStartSeconds'])*(when-n['start'])/n['duration']
            start = onset['sourceStartMs']/1000
            key = n['id']+'-reentry'
            if key in by_id or abs(cut-start) > .09:
                continue
            left = dict(n, duration=when-n['start'])
            right = dict(n, id=key, duration=row['stop']-when, start=when)
            a = dict(t, sourceEndSeconds=start, scoreEndSeconds=cut, releaseEvidence='next-attack')
            b = dict(t, noteId=key, sourceStartSeconds=start, scoreStartSeconds=cut,
                     sourceIds=[onset['id']], onsetEvidence='decoder')
            evidence.update(before=n, clock=t, noteId=key, boundaryId=onset['id'])
            changes[n['id']] = (left, right), (a, b), evidence
    if not changes:
        return
    updated = [m for n in notes for m in (changes[n['id']][0] if n['id'] in changes else [n])]
    times = [r for n in notes for r in (changes[n['id']][1] if n['id'] in changes else [timing[n['id']]])]
    if _rows((updated, times)):
        # The new boundary has a separate decoder witness and may not
        # inherit a phrase-recovery receipt from the preceding attack.
        carried = _receipts(report, by_id, timing, updated, times, {})
        return updated, times, [c[2] for c in changes.values()], carried
