"""Distinguish a sustained foreground from its octave pad in a stereo vocal mix.

The lead/backing separator can put both in one branch. A bright second partial
is also compatible with just one voice. Look for two harmonic series with
different stereo positions AND independent tuning, then decide prominence.
Never infer a missing layer from a previous occurrence of the melody.
"""
from __future__ import annotations

import numpy as np
import soundfile as sf
from scipy.fft import rfft

from .backing_spectrum import FPS

VERSION = 'stereo-registers-2'


def record(report, registers):
    """Seal recovered events at their final pitch before the ownership check.

    A recovery receipt covers the entire phrase set. One stale pitch would
    invalidate every returned phrase. Preserve the original observation and
    never re-sign a different note, start, release or source clock.
    """
    report['stereoRegisters'] = registers
    receipt = report.get('phraseRecovery')
    if not receipt or not registers['changes']:
        return
    updates = {(item['noteId'], item['before']): item['after'] for item in registers['changes']}
    events = []
    for event in receipt['events']:
        pitch = updates.get((event['noteId'], event['midi']))
        if pitch is not None:
            event = {**event, 'beforeRegisterMidi': event['midi'], 'midi': pitch}
        events.append(event)
    report['phraseRecovery'] = {**receipt, 'events': events}


def _slices(file, first, size, hop, frames, fft):
    file.seek(first)
    x = file.read(size+hop*(frames-1), dtype='float32', always_2d=True)
    # A wide pad may cancel in the mono fold-down. Keep mid and side separate
    # until both have been compared to the recording at exactly the same bins.
    x = np.stack([x[:, 0]+x[:, 1], x[:, 0]-x[:, 1]])
    blocks = np.lib.stride_tricks.sliding_window_view(x, size, axis=1)[:, ::hop]
    win = np.hanning(size).astype(np.float32)/size
    return abs(rfft(blocks*win, fft, workers=1))


def _peaks(spec, mix, rows, midi, scale):
    """Interpolate the strongest actual peak near each of the six harmonics."""
    bins = (440*scale) * 2**((midi[:, None]-69)/12) * np.arange(1, 7)
    radius = int(np.ceil(.034 * bins.max()))
    indices = np.rint(bins).astype(int)[:, :, None] + np.arange(-radius, radius+1)
    indices = np.clip(indices, 1, spec.shape[-1]-2)
    amp = np.hypot(*spec)
    mag = amp[rows[:, None, None], indices]
    idx = np.argmax(np.where(abs(indices-bins[:, :, None]) <= .034*bins[:, :, None], mag, 0), axis=-1)
    best = np.take_along_axis(indices, idx[:, :, None], axis=2)[:, :, 0]
    left, peak, right = [np.log(np.maximum(amp[rows[:, None], best+i], 1.e-10)) for i in (-1, 0, 1)]
    delta = .5*(left-right)/np.minimum(-1.e-7, left-2*peak+right)
    drift = 12*np.log2((best+np.clip(delta, -.5, .5))/bins)
    m, s = spec[:, rows[:, None], best]
    total = np.hypot(m, s)
    original = mix[:, rows[:, None], best]
    # Demand power in the *matching* spatial channel of the original too.
    present = ((peak > left) & (peak >= right) & (abs(drift) <= .55)
               & (original[0]*m+original[1]*s >= .4*total**2))
    return m, s, total, drift, present, amp.max(axis=1)[rows]


def _observe(spec, mix, rows, midi, scale):
    mid, side, strength, drift, present, level = _peaks(spec, mix, rows, midi, scale)
    relative = strength/np.maximum(level[:, None], 1.e-4)
    wide = side**2/np.maximum(strength**2, 1.e-12)
    both = np.all(present[:, :2] & (relative[:, :2] > .14), axis=1) & (level > 1.e-3)
    # f,3f,5f distinguish a low fundamental from a subharmonic. The upper
    # candidate at 2f must have a corroborating 4f or 6f in its own position.
    supported = present & (relative >= .075) & (abs(drift-drift[:, [0, 1]*3]) < .34)
    coherent = supported & (abs(wide-wide[:, [0, 1]*3]) < .42)
    series = np.any(coherent[:, 2::2], axis=1) & np.any(coherent[:, 3::2], axis=1)
    # Decide which layer is foreground only after finding both. A higher
    # pitch in the sides does not displace a centred lower melody.
    upper = mid[:, 1] > mid[:, 0]
    r = np.arange(len(rows))
    principal = upper.astype(int)
    pad = 1-principal
    centred = ((wide[r, principal] < .37) & (mid[r, principal] > 1.2*mid[r, pad]))
    position = (wide[r, pad] - wide[r, principal] > .23) & centred
    # One singer can enter earlier or keep singing after the pad releases.
    # Track the centre with its own fundamental and at least one overtone.
    sustain = (centred & present[r, principal] & (relative[r, principal] > .14) & (level > 1.e-3)
               & (coherent[r, principal+2] | coherent[r, principal+4]))
    # A strong centre voice can mask its partner at 2f. Check the two
    # third partials separately where the upper note's fundamental is shared.
    thirds = (supported[:, 2] & supported[:, 5]
              & (np.where(upper, wide[:, 2]-wide[:, 5], wide[:, 5]-wide[:, 2]) > .23))
    independent = ((abs(drift[:, 0]-drift[:, 1]) > .065)
                   | (thirds & (abs(drift[:, 2]-drift[:, 5]) > .065)))
    return both, series, position, independent, upper, sustain


def measure(vocals, original, notes, grid, check=lambda: None):
    """Test both possible registers of each sung event on the recording clock."""
    origin, beat = grid['offsetSeconds'], 60/grid['bpm']
    with sf.SoundFile(vocals) as voice, sf.SoundFile(original) as mix:
        rate = voice.samplerate
        if (voice.channels != 2 or mix.channels != 2 or rate != mix.samplerate or rate % FPS
                or not 12000 <= rate <= 96000 or abs(mix.frames-voice.frames) > rate*.05):
            return []
        hop = rate//FPS
        size = hop*4
        fft = 1 << (size*2-1).bit_length()
        count = 1+(min(voice.frames, mix.frames)-size)//hop
        if count < FPS//2:
            return []
        # One row per timed pitch hypothesis. No repeated-section lookup.
        candidates = np.zeros((count, 34), bool)
        for n in notes:
            p = n.get('midi')
            if p is None or n.get('vocalDelivery') == 'spoken' or n.get('velocity', 1) <= 0:
                continue
            a = origin+n['start']*beat
            b = a+n['duration']*beat
            for low in (p, p-12):
                if 40 <= low < 74:
                    candidates[max(0, round(a*FPS)-4):max(0, round(b*FPS)+1), low-40] = True
        measured = np.zeros((*candidates.shape, 6), bool)
        for i in range(0, count, 64):
            check()
            span = min(count-i, 64)
            rows, cols = np.nonzero(candidates[i:i+span])
            if not len(rows):
                continue
            signals = [_slices(f, i*hop, size, hop, span, fft) for f in (voice, mix)]
            measured[rows+i, cols] = np.stack(_observe(*signals, rows, cols+40, fft/rate), axis=1)
    return _regions(measured)


def _continuation(sustain, i, j):
    """Find adjacent foreground frames. A gap longer than one analysis
    window breaks the line. Masked frames never count towards coverage."""
    left, right = i, j
    while left and sustain[max(0, left-4):left].any():
        left -= 1
    while right < len(sustain) and sustain[right:right+4].any():
        right += 1
    return (np.flatnonzero(sustain[left:right]) + left).tolist()


def _paired_runs(hits, continuous):
    """An effect can narrow the sound without changing either singer.
    Bridge only when BOTH series and centre direction persist throughout.
    Such frames do not become independent votes for the pair."""
    gaps = [k for k in np.flatnonzero(np.diff(hits) > FPS*.24)+1
            if not continuous[hits[k-1]+1:hits[k]].all()]
    return np.split(hits, gaps)


def _regions(measured):
    out = []
    for k in range(measured.shape[1]):
        both, series, position, independent, upper, sustain = measured[:, k].T
        for high in (False, True):
            active = both & position & (upper == high)
            hits = np.flatnonzero(active)
            continuous = both & series & sustain & (upper == high)
            for group in _paired_runs(hits, continuous):
                if len(group) < .36*FPS:
                    continue
                i, j = group[0], group[-1]+1
                # A single singer with a stereo delay can alternate odd and
                # even partials between the sides but shares one tuning.
                distinct = series[group] & independent[group]
                if (j-i < .5*FPS or len(group) < .4*(j-i) or np.mean(both[i:j]) < .68
                        or series[group].sum() < .28*len(group) or distinct.sum() < max(3, .12*len(group))):
                    continue
                main, support = (k+52, k+40) if high else (k+40, k+52)
                # Frame indices stay local to this analysis. Each resulting
                # note gets only the evidence actually inside its own span.
                frames = dict(supportFrames=(np.flatnonzero(both[i:j])+i).tolist(),
                              pairedFrames=group.tolist(), distinctFrames=group[distinct].tolist())
                out.append(dict(start=round((int(i)+1.5)/FPS, 4), end=round((int(j)+1.5)/FPS, 4),
                                frames=frames, centre=_continuation(sustain & (upper == high), i, j),
                                main=main, support=support, pairedFrames=len(group),
                                distinctFrames=int(distinct.sum()), supportFrames=int(both[i:j].sum())))
    return sorted(out, key=lambda item: item['start'])


def _guides(region, backing, origin, beat):
    """A separated pad can be split at different syllables from the lead.
    Intersect both clocks and count the union, never the sum of duplicates."""
    a, b = region['start'], region['end']
    spans = []
    for n in backing:
        if (n['midi'] != region['support'] or n.get('vocalDelivery') == 'spoken'
                or n.get('origin') == 'manual' or n.get('velocity', 1) <= 0):
            continue
        t = origin+n['start']*beat
        u = t+n['duration']*beat
        left, right = n['sourceStartMs']/1000, n['sourceEndMs']/1000
        lo, hi = max(t, left, a), min(u, right, b)
        if hi <= lo:
            continue
        start = max(n['start'], round((lo-origin)/beat*4)/4)
        stop = min(n['start']+n['duration'], round((hi-origin)/beat*4)/4)
        if stop-start >= .5:
            spans.append((lo, hi, dict(id=n['id'], start=start, duration=stop-start)))
    spans.sort(key=lambda s: s[0])
    edge, covered = a, 0.
    for lo, hi, _ in spans:
        if lo < edge-1e-5:
            return []  # ambiguous overlapping notes in the supposedly monophonic guide
        covered += hi-lo
        edge = hi
    return spans if covered >= .65*(b-a) else []


def _in_span(frames, start, stop):
    # Live score boundaries may be NumPy scalars. Summing np.bool_ produces
    # an int64 that cannot be saved with the foreground evidence.
    return sum(1 for f in frames if start*FPS <= f+2 < stop*FPS)


def _continues(region, t, u):
    """Check each exposed end on its own. A clear attack cannot vouch for
    an unvoiced release and the reverse is equally unsafe."""
    centre = region.get('centre', ())
    for start, stop in [(t, min(region['start'], u)), (max(region['end'], t), u)]:
        if (stop-start)*FPS >= 4 and _in_span(centre, start, stop) < .54*(stop-start)*FPS:
            return False
    return _in_span(centre, t, u) >= .54*(u-t)*FPS


def _pair(region, lo, hi, guide):
    if hi <= lo:
        return None
    pair = {k: v for k, v in region.items() if k not in ('frames', 'centre')}
    if 'frames' in region:
        counts = {k: _in_span(values, lo, hi) for k, values in region['frames'].items()}
        if counts['distinctFrames'] < 3:
            return None
        pair.update(counts)
    return {**pair, 'start': lo, 'end': hi, 'guide': guide}


def reconcile(notes, clock, grid, regions, backing):
    """Keep attacks and lyrics intact. Only strong, sustained evidence can
    reassign an event's register. A conflicting ad lib needs review."""
    timing = {e['noteId']: e for e in clock}
    audit = dict(version=VERSION, candidates=len(regions), pairs=[], changes=[])
    answer = [dict(n) for n in notes]
    linked = {n.get(key) for n in notes for key in ('tieTo', 'slurTo')}
    origin, beat = grid['offsetSeconds'], 60/grid['bpm']
    used = set()
    assigned = {}
    for region in regions:
        a, b = region['start'], region['end']
        spans = _guides(region, backing, origin, beat)
        if not spans:
            continue
        candidates = []
        covered = 0.
        for n in answer:
            row = timing.get(n['id'])
            if not row or row.get('fallback'):
                break
            t, u = row['sourceStartSeconds'], row['sourceEndSeconds']
            overlap = min(u, b)-max(t, a)
            if overlap <= 0 or overlap < .25*(u-t):
                continue
            if (n.get('origin') != 'transcribed' or n.get('vocalDelivery') == 'spoken'
                    or n['id'] in linked or n.get('lyric') or n.get('tieTo') or n.get('slurTo')
                    or n.get('ornament') or n.get('graceBefore') or n.get('velocity', 1) <= 0
                    or n.get('midi') not in (region['main'], region['support'])):
                break
            if n['midi'] != region['main'] and overlap < .54*(u-t) and not _continues(region, t, u):
                continue
            start = origin+n['start']*beat
            if min(start+n['duration']*beat, b)-max(start, a) <= 0:
                continue
            candidates.append(n)
            covered += overlap
        else:
            if covered < .57*(b-a) or any(p['end'] > a for p in audit['pairs']):
                continue
            for lo, hi, guide in spans:
                if guide['id'] in used:
                    continue
                left = max(guide['start'], candidates[0]['start'])
                right = min(guide['start']+guide['duration'], candidates[-1]['start']+candidates[-1]['duration'])
                if right-left < .5:
                    continue
                active = [n for n in answer if n['start'] < right-1e-5 and n['start']+n['duration'] > left+1e-5]
                if not active or any(n not in candidates or assigned.get(n['id'], region['main']) != region['main']
                                     for n in active):
                    continue
                guide.update(start=left, duration=right-left)
                pair = _pair(region, max(lo, origin+left*beat), min(hi, origin+right*beat), guide)
                if not pair:
                    continue
                for n in active:
                    assigned[n['id']] = region['main']
                    if n['midi'] != region['main']:
                        audit['changes'].append(dict(noteId=n['id'], before=n['midi'], after=region['main']))
                        n['midi'] = region['main']
                used.add(guide['id'])
                audit['pairs'].append({**pair, 'anchors': [n['id'] for n in active]})
    return answer, audit
