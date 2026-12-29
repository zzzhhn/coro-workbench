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

from .backing_spectrum import FPS, pitch_at, sustained_100hz
from .lead_recovery import _rows

VERSION = 'stereo-registers-8'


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


def _shared_harmonics(mid, side, shared):
    """Does the apparent upper singer also carry the lower odd harmonics?

    A bright unison can pass the two-vibrato and stereo tests. Subtract
    the other singer's stable image from each odd band. Test whether
    *both* residuals still move with half the upper carrier's phase.
    This can veto an octave, never supply one.
    """
    odd, other = mid[:, ::2], side[:, ::2]
    energy = np.maximum((abs(other)**2).sum(axis=0), 1e-12)

    def without_partner(x):
        return x-other*((x*other.conj()).sum(axis=0)/energy)

    # Orthogonalise both sides of the fit. Removing the partner only from
    # the audio also removes part of the carrier when they start in tune.
    residual = without_partner(odd)
    phase = np.unwrap(np.angle(mid[:, 1]))
    carriers = without_partner(np.exp(.5j*phase[:, None]*np.array([1., 3.])))
    norm = np.maximum(np.linalg.norm(carriers, axis=0), .15*np.sqrt(len(mid)))
    locked = abs((residual*carriers.conj()).sum(axis=0))/norm
    strength = locked.min() / max(np.linalg.norm(mid[:, 1]), 1e-9)
    coherence = np.prod(locked / np.maximum(np.linalg.norm(residual, axis=0), 1e-9))
    # Without an independently tracked pitch, residual odd bands from
    # several singers in unison are a particular risk. Count weaker locks.
    if shared and strength > .075 and coherence > .25**2:
        return True
    # Quieter partials require stronger phase agreement in both bands.
    return (strength > .025 and coherence > .70**2) or (strength > .10 and coherence > .45**2)


def _unison(voice, low, high_in_centre, start, stop, *, shared=False, alone=False):
    """Keep complex phase only for the short slices that survived magnitude checks."""
    rate = voice.samplerate
    frequency = 440*2**((low-69)/12)
    # A half-semitone of drift at 3f can fall outside a fixed Hann window
    # for high voices. Ten periods put that drift within one Fourier bin.
    size, hop = round(min(.06, 10/frequency)*rate), round(.01*rate)
    omega = (2*np.pi/rate)*frequency*np.arange(1, 4)
    kernel = np.exp(-1j*np.arange(size)[:, None]*omega)*(np.hanning(size)/size)[:, None]
    matches = tested = 0
    while start < stop:
        length = min(stop-start, 4.)
        voice.seek(max(0, round(rate*start)))
        data = voice.read(round(length*rate), dtype='float32', always_2d=True)
        if len(data) < size:
            break
        slices = np.lib.stride_tricks.sliding_window_view(data, size, axis=0)[::hop]
        bands = slices @ kernel
        bands *= np.exp(-1j*np.arange(len(bands))[:, None, None]*hop*omega)
        mid, side = bands[:, 0]+bands[:, 1], bands[:, 0]-bands[:, 1]
        if not high_in_centre:
            mid, side = side, mid
        if alone:
            # After the partner releases, projecting out the other channel
            # would also cancel an off-centre copy of the remaining singer.
            side = np.zeros_like(side)
        width = min(len(mid), 60)
        for i in range(0, len(mid)-width+1, 15):
            matches += _shared_harmonics(mid[i:i+width], side[i:i+width], shared)
            tested += 1
        start += length
    return matches >= min(2, tested) and 3*matches >= tested and tested > 0


def _peaks(spec, mix, rows, midi, scale):
    """Test six harmonics and the first two partials of a competing fifth."""
    bins = (440*scale) * 2**((midi[:, None]-69)/12) * np.array([1, 2, 3, 4, 5, 6, 2/3, 4/3])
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
    return _relations(*_peaks(spec, mix, rows, midi, scale))


def _relations(mid, side, strength, drift, present, level):
    relative = strength/np.maximum(level[:, None], 1.e-4)
    wide = side**2/np.maximum(strength**2, 1.e-12)
    both = np.all(present[:, :2] & (relative[:, :2] > .14), axis=1) & (level > 1.e-3)
    # f,3f,5f distinguish a low fundamental from a subharmonic. The upper
    # candidate at 2f must have a corroborating 4f or 6f in its own position.
    supported = present[:, :6] & (relative[:, :6] >= .075) & (abs(drift[:, :6]-drift[:, [0, 1]*3]) < .34)
    coherent = supported & (abs(wide[:, :6]-wide[:, [0, 1]*3]) < .42)
    series = np.any(coherent[:, 2::2], axis=1) & np.any(coherent[:, 3::2], axis=1)
    # A fifth below f has its third partial at 2f. Reject an apparent
    # upper octave if a stronger, identically placed lower series explains it.
    related = (np.all(present[:, 6:], axis=1) & (abs(drift[:, 6]-drift[:, 1]) < .34)
               & (abs(drift[:, 6]-drift[:, 7]) < .34) & (abs(wide[:, 6]-wide[:, 7]) < .35))
    # Test the matching spatial channel: the foreground's own second
    # harmonic shares this bin and can dominate the combined magnitude.
    voice = np.where((mid[:, 1] > mid[:, 0])[:, None], mid, side)
    fifth = related & (voice[:, 6] > voice[:, 1]) & (voice[:, 7] > .35*voice[:, 1])
    both &= ~fifth
    # Decide which layer is foreground only after finding both. A higher
    # pitch in the sides does not displace a centred lower melody.
    upper = mid[:, 1] > mid[:, 0]
    r = np.arange(len(mid))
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
    # Reverb can move a partial without changing its pitch. Follow an
    # established centre through this, without adding votes for a duet.
    trace = supported[r, principal+2] | supported[r, principal+4]
    sustain |= both & trace & (mid[r, principal] > 1.2*mid[r, pad])
    # Once only one singer is left, a vowel can make its second partial
    # louder than the fundamental. An almost identical tuning (2.5 cents)
    # and spatial position cannot carry an upper line into that vowel.
    sustain &= ~(upper & both & ~independent & (abs(drift[:, 0]-drift[:, 1]) < .025)
                 & (abs(wide[:, 0]-wide[:, 1]) < .075))
    return both, series, position, independent, upper, sustain


def measure(vocals, original, notes, grid, check=lambda: None, *, contour=None):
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
    # Four hops per window, unlike the centred and padded backing spectrum.
    # Compare the isolated voice at the centre of the actual recorded slice.
    lead_pitch = None
    if contour is not None and len(contour['time']):
        lead_pitch = pitch_at(contour, (np.arange(count)+2)/FPS)
    accepted = []
    with sf.SoundFile(vocals) as voice:
        for region in _regions(measured, lead_pitch):
            check()
            a, b = region['main'], region['support']
            if not _unison(voice, min(a, b), a > b, region['start'], region['end']):
                accepted.append(region)
    return accepted


def _continuation(sustain, i, j):
    """Find adjacent foreground frames. A gap longer than one analysis
    window breaks the line. Masked frames never count towards coverage."""
    left, right = i, j
    while left and sustain[max(0, left-4):left].any():
        left -= 1
    while right < len(sustain) and sustain[right:right+4].any():
        right += 1
    return (np.flatnonzero(sustain[left:right]) + left).tolist()


def _paired_runs(hits, continuous, series):
    """An effect can narrow the sound without changing either singer.
    Bridge only while both tones and centre persist throughout. An
    overtone may drop below the noise floor for one analysis window.
    Such frames do not become independent votes for the pair."""
    gaps = []
    for k in np.flatnonzero(np.diff(hits) > FPS*.24)+1:
        i, j = hits[k-1], hits[k]
        witnesses = np.flatnonzero(series[i:j+1])
        if (not continuous[i+1:j].all() or not len(witnesses)
                or np.diff(witnesses, prepend=0, append=j-i).max() > 4):
            gaps.append(k)
    return np.split(hits, gaps)


def _masked_turns(lead_pitch, main, both, active, series, independent, reverse):
    """Where a short answer captures the separator, the two original
    harmonic series may still be audible. Keep only interior spans bounded
    by the same measured pitch. These can never initiate a duet."""
    if lead_pitch is None:
        return []
    hits = np.flatnonzero(abs(lead_pitch-main) < .55)
    turns = []
    gaps = np.diff(hits)-1
    # Anything as long as an independently detectable hold needs its own
    # evidence. Shorter gaps still need stereo witnesses in *both* halves.
    for k in np.flatnonzero((gaps >= 3) & (gaps < .6*FPS)):
        i, j = hits[k]+1, hits[k+1]
        mid = (i+j)//2
        if not both[i:j].all() or active[i:j].mean() < .4 or reverse[i:j].sum() >= 4:
            continue
        distinct = active[i:j] & series[i:j] & independent[i:j]
        if distinct.sum() >= 3 and distinct[:mid-i].any() and distinct[mid-i:].any():
            # Translate the centre of the four-hop stereo window to the
            # padded analysis clock. Only store indices, never audio.
            turns.append((int(i)+2, int(j)+2))
    return turns


def _regions(measured, lead_pitch=None):
    out = []
    for k in range(measured.shape[1]):
        both, series, position, independent, upper, sustain = measured[:, k].T
        for high in (False, True):
            active = both & position & (upper == high)
            hits = np.flatnonzero(active)
            if not len(hits):
                continue
            main, support = (k+52, k+40) if high else (k+40, k+52)
            foreground = sustain & (upper == high)
            if lead_pitch is not None:
                # A separated voice can corroborate a masked centre, but
                # cannot start a pair, count as another vote or reverse it.
                agrees = (abs(lead_pitch-main) < .55) & both & series & independent
                foreground |= agrees & (~position | (upper == high))
            continuous = both & foreground
            turns = _masked_turns(lead_pitch, main, both, active, series, independent,
                                  both & position & (upper != high))
            last = None
            for group in _paired_runs(hits, continuous, series):
                if len(group) < .36*FPS:
                    continue
                i, j = group[0], group[-1]+1
                # A single singer with a stereo delay can alternate odd and
                # even partials between the sides but shares one tuning.
                distinct = series[group] & independent[group]
                if (j-i < .5*FPS or len(group) < .4*(j-i) or np.mean(both[i:j]) < .68
                        or series[group].sum() < .28*len(group) or distinct.sum() < max(3, .12*len(group))):
                    continue
                # Frame indices stay local to this analysis. Each resulting
                # note gets only the evidence actually inside its own span.
                frames = dict(supportFrames=(np.flatnonzero(both[i:j])+i).tolist(),
                              pairedFrames=group.tolist(), distinctFrames=group[distinct].tolist())
                item = dict(start=round((int(i)+1.5)/FPS, 4), end=round((int(j)+1.5)/FPS, 4),
                            frames=frames, centre=_continuation(foreground, i, j),
                            main=main, support=support, pairedFrames=len(group),
                            distinctFrames=int(distinct.sum()), supportFrames=int(both[i:j].sum()))
                # The two sides must each qualify on their own. A weak
                # middle can sustain a pad, never establish a new one.
                if (last is not None and 0 < i-last < .5*FPS and both[last:i].all()
                        and not (position[last:i] & (upper[last:i] != high)).any()
                        and foreground[last:i].mean() >= .68):
                    item['continuousFrom'] = out[-1]['end']
                if turns:
                    item['turns'] = turns
                last = j
                out.append(item)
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
    pair = {k: v for k, v in region.items() if k not in ('frames', 'centre', 'continuousFrom', 'turns')}
    if 'frames' in region:
        counts = {k: _in_span(values, lo, hi) for k, values in region['frames'].items()}
        if counts['distinctFrames'] < 3:
            return None
        pair.update(counts)
    return {**pair, 'start': lo, 'end': hi, 'guide': guide}


def _plain(n, linked):
    return (n.get('origin') == 'transcribed' and n.get('vocalDelivery') != 'spoken'
            and n['id'] not in linked and not n.get('lyric') and not n.get('tieTo') and not n.get('slurTo')
            and not n.get('ornament') and not n.get('graceBefore') and n.get('velocity', 1) > 0
            and n.get('midi') is not None)


def _editable(n, linked, region):
    return _plain(n, linked) and n['midi'] in (region['main'], region['support'])


def _independent_holds(regions, backing, origin, beat, notes, timing, linked, used):
    """Look for an independently sustained centre while the mono path
    follows a response or a longer pad. Do not replace that path. Both
    separated pitch tracks must still corroborate the hold at decoding."""
    for r in regions:
        if 'frames' not in r:
            continue
        for lo, hi, guide in _guides(r, backing, origin, beat):
            if guide['id'] in used or hi-lo < .6:
                continue
            start, end = guide['start'], guide['start']+guide['duration']
            a, b = max(lo, origin+start*beat), min(hi, origin+end*beat)
            span = _pair(r, a, b, guide)
            if not span or span['distinctFrames'] < 4 or span['pairedFrames'] < .5*(b-a)*FPS:
                continue
            active = [n for n in notes if n['start'] < end-1e-5 and n['start']+n['duration'] > start+1e-5]
            if (not active or any(not _plain(n, linked) or abs(n['midi']-r['main']) <= 1
                                  or timing[n['id']]['sourceStartSeconds'] >= b
                                  or timing[n['id']]['sourceEndSeconds'] <= a for n in active)):
                continue
            if len(active) == 1 and active[0]['midi'] == r['support']:
                # Two separated contours can later locate the edges *inside*
                # this sustained note. Do not borrow from another syllable.
                row = timing[active[0]['id']]
                span['within'] = [row['sourceStartSeconds'], row['sourceEndSeconds']]
                span['turns'] = [[i, j] for i, j in r.get('turns', ())
                                 if span['within'][0]*FPS <= i-1 and j < span['within'][1]*FPS]
            yield {**span, 'anchors': [n['id'] for n in active]}


def _same_pad(pairs, region, piece, active, timing):
    """Join two confirmed pieces only inside a single already established
    sung event and a single backing note. The middle adds no stereo votes."""
    start = region['continuousFrom']
    if not pairs or len(active) != 1 or abs(start-pairs[-1]['end']) > 1/FPS:
        return
    prev = pairs[-1]
    note, = active
    row = timing[note['id']]
    if (prev['anchors'] != [note['id']] or prev['main'] != region['main']
            or prev['guide']['id'] != piece['guide']['id'] or piece['start'] > region['start']+1/FPS
            or row['sourceStartSeconds'] > prev['end'] or row['sourceEndSeconds'] < piece['start']):
        return
    gap = round((region['start']-start)*FPS)
    prev['guide']['duration'] = piece['guide']['start']+piece['guide']['duration']-prev['guide']['start']
    prev['end'] = piece['end']
    for k in ('distinctFrames', 'pairedFrames', 'supportFrames'):
        prev[k] += piece[k]
    prev['supportFrames'] += gap


def _connected(n, m, timing, beat):
    """Both notation and recording must be continuous. Never leap over a rest."""
    gap = (m['start']-n['start']-n['duration'])*beat
    actual = timing[m['id']]['sourceStartSeconds']-timing[n['id']]['sourceEndSeconds']
    return max(abs(gap), abs(actual)) < 4/FPS


def _extend(anchors, notes, timing, region, linked, origin, beat):
    """Keep the same singer through a split vowel, including a later solo
    release. Never extend the second voice or touch a different word."""
    active = set(anchors)
    for step in (-1, 1):
        current = None
        for note in notes[::step]:
            if note['id'] in anchors:
                current = note
                continue
            if not current:
                continue
            left, right = (current, note) if step == 1 else (note, current)
            row = timing[note['id']]
            t, u = row['sourceStartSeconds'], row['sourceEndSeconds']
            start, stop = origin+note['start']*beat, origin+(note['start']+note['duration'])*beat
            # A later duet can overlap the end of the preceding syllable.
            # To change that syllable's octave, require the centre singer
            # already within half an analysis window of its recorded attack.
            # Only the observed clock can locate a consonant before the grid.
            late_entry = (step < 0 and note.get('midi') != region['main']
                          and not _in_span(region.get('centre', ()), t, t+2/FPS+1e-9))
            if (not _editable(note, linked, region) or not _connected(left, right, timing, beat)
                    or late_entry
                    or min(u, stop)-max(t, start) < 4/FPS
                    or not _continues(region, t, u) or not _continues(region, start, stop)):
                current = None
                continue
            active.add(note['id'])
            current = note
    return active


def reconcile(notes, clock, grid, regions, backing):
    """Keep attacks and lyrics intact. Only strong, sustained evidence can
    reassign an event's register. A conflicting ad lib needs review."""
    timing = {e['noteId']: e for e in clock}
    audit = dict(version=VERSION, candidates=len(regions), pairs=[], changes=[])
    answer = [dict(n) for n in notes]
    if any(n['id'] not in timing or timing[n['id']].get('fallback') for n in notes):
        return answer, audit
    ordered = sorted(answer, key=lambda n: n['start'])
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
        for n in ordered:
            row = timing[n['id']]
            t, u = row['sourceStartSeconds'], row['sourceEndSeconds']
            overlap = min(u, b)-max(t, a)
            if overlap <= 0:
                continue
            if not _editable(n, linked, region):
                if overlap >= .25*(u-t):
                    break
                continue
            # A pad covering most of the note does not certify the lead's
            # exposed attack or release. Check both ends independently.
            start = origin+n['start']*beat
            if n['midi'] != region['main'] and (not _continues(region, t, u)
                    or not _continues(region, start, start+n['duration']*beat)):
                continue
            if min(start+n['duration']*beat, b)-max(start, a) <= 0:
                continue
            candidates.append(n)
            covered += overlap
        else:
            if covered < .57*(b-a) or any(p['end'] > a for p in audit['pairs']):
                continue
            anchored = set()
            for lo, hi, guide in spans:
                if guide['id'] in used and 'continuousFrom' not in region:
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
                if guide['id'] in used:
                    _same_pad(audit['pairs'], region, pair, active, timing)
                    continue
                for n in active:
                    anchored.add(n['id'])
                used.add(guide['id'])
                audit['pairs'].append({**pair, 'anchors': [n['id'] for n in active]})
            if not anchored:
                continue
            foreground = _extend(anchored, ordered, timing, region, linked, origin, beat)
            for n in ordered:
                if n['id'] not in foreground or assigned.get(n['id'], region['main']) != region['main']:
                    continue
                assigned[n['id']] = region['main']
                if n['midi'] != region['main']:
                    audit['changes'].append(dict(noteId=n['id'], before=n['midi'], after=region['main']))
                    n['midi'] = region['main']
    audit['holds'] = list(_independent_holds(regions, backing, origin, beat, ordered, timing, linked, used))
    return answer, audit


def _heard_earlier(region, t, u):
    """A duet later in a vowel is not proof of two singers at the attack."""
    frames = region['frames']
    centre = [j+2 for j in region['centre'] if t*FPS <= j+2 < u*FPS]
    return (u-t >= .32 and len(centre) >= .7*(u-t)*FPS
            and centre[0]-t*FPS <= 2 and u*FPS-centre[-1] <= 2
            and all(j-i <= 5 for i, j in zip(centre, centre[1:]))
            and _in_span(frames['pairedFrames'], t, u) >= .2*FPS
            and _in_span(frames['distinctFrames'], t, u) >= 2)


def align_entrances(notes, clock, grid, regions, backing, mixed, report):
    """A separator can give the first half of a held lead to its backing
    output. Recover the mix attack only in an already accepted duet. The
    second voice must still enter at its own independently supported time.
    """
    resolved, audit = reconcile(notes, clock, grid, regions, backing)
    replaced = set(report.get('replaced', ()))
    if not audit['pairs'] or not replaced:
        return resolved, clock, audit
    origin, beat = grid['offsetSeconds'], 60/grid['bpm']
    rows = {r['noteId']: r for r in clock}
    source = {r['noteId']: r for r in mixed[1]}
    guides = {n['id']: n for n in backing}
    protected = {e['noteId'] for e in report.get('phraseRecovery', {}).get('events', ())}
    linked = {n.get(k) for line in (notes, mixed[0]) for n in line for k in ('tieTo', 'slurTo')}
    ordered = sorted(notes, key=lambda n: n['start'])
    previous = {n['id']: prior for prior, n in zip(ordered, ordered[1:])}
    targets = {n['id']: n for n in notes}
    entries = []
    for pair in audit['pairs']:
        key = pair['anchors'][0]
        n, row = targets[key], rows[key]
        pad = guides[pair['guide']['id']]
        start = pad['start']
        if (key in protected or not _plain(n, linked) or n['midi'] != pair['main']
                or n['start']-start < .5 or pair['guide']['start'] != n['start']
                or row.get('wordId') is not None or row.get('consonantGapCandidate')):
            continue
        matches = [m for m in mixed[0] if m['id'] in replaced and m['start'] == start
                   and m['midi'] == pair['support'] and _plain(m, linked)
                   and (m['start']+m['duration']-n['start'])*beat >= .2]
        if len(matches) != 1:
            continue
        mix = matches[0]
        raw = source[mix['id']]
        t, u = raw['sourceStartSeconds'], row['sourceStartSeconds']
        s, e = origin+start*beat, origin+n['start']*beat
        prior = previous.get(key)
        if (raw.get('fallback') is not False or raw.get('wordId') is not None
                or raw.get('consonantGapCandidate') or abs(t-pad['sourceStartMs']/1000) > .06
                or abs(t-s) > .25*beat or abs(u-e) > .25*beat or raw['sourceEndSeconds'] < u+.2
                or (prior and (prior['start']+prior['duration'] > start+1e-6
                               or rows[prior['id']]['sourceEndSeconds'] > t+1e-6))):
            continue
        region = next((r for r in regions if r['main'] == pair['main'] and r['support'] == pair['support']
                       and r['start'] <= pair['start'] and r['end'] >= pair['end']), None)
        if not region or not (_heard_earlier(region, t, u) and _heard_earlier(region, s, e)):
            continue
        entries.append(dict(noteId=key, mixedId=mix['id'], guideId=pad['id'], beforeBeat=n['start'],
                            beforeSourceSeconds=u, startBeat=start, sourceSeconds=t))
        targets[key] = dict(n, start=start, duration=n['start']+n['duration']-start)
        ids = dict.fromkeys([*raw['sourceIds'], *row['sourceIds']])
        rows[key] = dict(row, sourceStartSeconds=t, scoreStartSeconds=s, sourceIds=list(ids))
    if not entries:
        return resolved, clock, audit
    # Re-intersect both clocks, including evidence counts and anchor ids.
    # A timing correction may not displace a different singer or a hold.
    timeline = [rows[row['noteId']] for row in clock]
    updated, check = reconcile(list(targets.values()), timeline, grid, regions, backing)
    def identities(result):
        return [(p['guide']['id'], p['main'], p['anchors']) for p in result['pairs']]
    if identities(check) != identities(audit) or check['changes'] != audit['changes'] or check['holds'] != audit['holds']:
        return resolved, clock, audit
    return updated, timeline, {**check, 'entrances': entries}


def _replies(notes, timing):
    """A short stepwise answer between two higher sung anchors.

    Only consider a whole excursion that would lose both octave jumps.
    Never lift the first few notes and leave a new jump inside the answer.
    """
    for i in range(1, len(notes) - 4):
        left, first = notes[i - 1:i + 1]
        x, y = timing[left['id']], timing[first['id']]
        if (not 8 <= left['midi'] - first['midi'] <= 16
                or x['sourceEndSeconds'] - x['sourceStartSeconds'] < .6
                or y['sourceStartSeconds'] - x['sourceEndSeconds'] > .4):
            continue
        for j in range(i + 1, len(notes)):
            last, right = notes[j - 1:j + 1]
            step = right['midi'] - last['midi']
            stop = timing[last['id']]['sourceEndSeconds']
            rest = timing[right['id']]['sourceStartSeconds'] - stop
            if rest < -.001 or stop - y['sourceStartSeconds'] > 6:
                break
            if 8 <= step <= 16:
                if j - i >= 4 and rest < 1.6:
                    yield i, j
                break
            if abs(step) > 5 or rest > .30:
                break


def _trace_octaves(voice, mix, rows, low, scale, locked):
    """Summarize two-register evidence on the actual vowel, not on a grid cell."""
    peaks = _peaks(voice, mix, rows, low, scale)
    both, series, position, independent, high, sustain = _relations(*peaks)
    mid, _, _, drift, present, level = peaks
    clear = both & series & position & independent
    forward = sustain & high
    audible = present[:, 1] & (mid[:, 1] > .45 * mid[:, 0]) & (mid[:, 1] > .20 * level)
    if (audible.mean() < .55 or (clear & ~high).any() or (sustain & ~high).mean() > .33):
        return None
    if not locked and forward.mean() >= .40:
        # Attacks and releases produce false detuning even in a single
        # perfectly harmonic sound. Require continuous evidence inside it.
        separated = sustained_100hz((clear & high)[3:-3], .04)
        return 'distinct' if separated else 'centred'
    # One internal vowel may briefly blend in the centre. A loud overtone,
    # or a whole syllable whose odd partials lock to the carrier, cannot
    # bridge it. Require a *local* run of two diverging harmonic series
    # with the same drift inside each series, present in the recording.
    f, g, third, fourth = drift[:, :4].T
    split = (both & series & independent & audible & present[:, :4].all(axis=1)
             & (abs(f - third) < .09) & (abs(g - fourth) < .09)
             & (abs(f - g) > .065) & (abs(third - fourth) > .08)
             & ((g - f) * (fourth - third) > 0))
    if sustained_100hz(split[3:-3], .04):
        return 'overlap'
    return None


def _reply_proof(voice, original, phrase, timing):
    # A 160 ms window resolves the lower partials. Step on the vowel's
    # own clock so leading silence cannot move it between analysis frames.
    rate = voice.samplerate
    hop = round(.01 * rate)
    size = 2 * round(.08 * rate)
    fft = 1 << (size * 2 - 1).bit_length()
    proof = []
    for n in phrase:
        row = timing[n['id']]
        start, stop = row['sourceStartSeconds'], row['sourceEndSeconds']
        first = round(start * rate) - size // 2
        count = round((stop-start)*rate/hop)
        if (first < 0 or not 16 <= count <= 100
                or first + size + (count-1)*hop > min(voice.frames, original.frames)):
            return None
        signals = [_slices(f, first, size, hop, count, fft) for f in (voice, original)]
        lock = _unison(voice, n['midi'], True, start, stop)
        state = _trace_octaves(*signals, np.arange(count), np.full(count, n['midi']), fft/rate, lock)
        if not state:
            return None
        proof.append(state)
    anchors = [i for i, name in enumerate(proof) if name == 'distinct']
    if len(anchors) < 3 or len({phrase[i]['midi'] for i in anchors}) < 2 or proof.count('overlap') > 1:
        return None
    if 'overlap' in proof:
        i = proof.index('overlap')
        if i - 1 not in anchors or i + 1 not in anchors:
            return None
    return proof


def short_replies(directory, notes, clock, mixed, audit, check, switches=()):
    """Follow an established high melody through a measured octave double.

    This selects one register. It never creates a second singer or a new
    attack and never assigns an interval from another passage.
    """
    if not mixed or not _rows((notes, clock)):
        return notes
    timing = {r['noteId']: r for r in clock}
    blocked = {e['noteId'] for e in audit['changes']}
    blocked.update(k for e in audit['pairs'] for k in e.get('anchors', []))
    blocked.update(n['tieTo'] for n in notes if n.get('tieTo'))
    slurs = {n['slurTo']: n['id'] for n in notes if n.get('slurTo')}

    def allowed(n, unit=()):
        if n['id'] in slurs and slurs[n['id']] not in unit:
            return False
        if n.get('slurTo') in unit:
            n = dict(n, slurTo=None)
        return (_plain(n, blocked) and not n.get('locked') and not n.get('sourceTuplet')
                and not n.get('tuplet') and timing[n['id']].get('wordId') is None)

    changes, proofs = {}, []
    for i, j in _replies(notes, timing):
        check()
        whole = notes[i - 1:j + 1]
        if not all(map(allowed, whole)):
            continue
        phrase = notes[i:j]
        ceiling = max(whole[0]['midi'], whole[-1]['midi'])
        if any(not 40 <= n['midi'] <= min(66, ceiling - 10) for n in phrase):
            continue
        for edge in (whole[0], whole[-1]):
            x = timing[edge['id']]
            f0 = pitch_at(mixed, np.arange(x['sourceStartSeconds'], x['sourceEndSeconds'], .01))
            if (abs(f0 - edge['midi']) < .65).sum() < max(5, len(f0) * .45):
                break
        else:
            with (sf.SoundFile(directory/'stem-vocals.wav') as voice,
                  sf.SoundFile(directory/'analysis.wav') as original):
                if (voice.channels != 2 or original.channels != 2 or voice.samplerate != original.samplerate
                        or not 12000 <= voice.samplerate <= 96000
                        or abs(voice.frames-original.frames) > voice.samplerate*.05):
                    return notes
                proof = _reply_proof(voice, original, phrase, timing)
            if proof:
                proofs.append(dict(left=whole[0]['id'], right=whole[-1]['id'],
                                   notes=[n['id'] for n in phrase], evidence=proof))
                for n in phrase:
                    changes[n['id']] = dict(noteId=n['id'], before=n['midi'], after=n['midi'] + 12)
    if not changes:
        return notes
    if switches:
        from .vocal_retake import confirmed_returns
        blocked.update(changes)
        with (sf.SoundFile(directory/'stem-vocals.wav') as voice,
              sf.SoundFile(directory/'analysis.wav') as original):
            by_id = {n['id']: n for n in notes}
            for trace in confirmed_returns(notes, timing, list(proofs), switches, allowed, voice, original, check):
                proofs.append(trace)
                blocked.update(trace['notes'])
                for key in trace['notes']:
                    pitch = by_id[key]['midi']
                    changes[key] = dict(noteId=key, before=pitch, after=pitch+12)
    audit['shortReplies'] = proofs
    audit['changes'].extend(changes.values())
    return [dict(n, midi=changes[n['id']]['after']) if n['id'] in changes else n for n in notes]
