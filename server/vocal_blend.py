"""A separated backing stem can still contain two simultaneous singers.

Only examine an unassigned sustained guide. A second contour from the
lead separator is not assumed here. Instead both series must be present
in the backing signal, the pre-split vocals and the recording together.
Neither the score nor the backing note is transposed by this check.
"""
from __future__ import annotations

import numpy as np
import soundfile as sf
from scipy.fft import next_fast_len, rfft

from .backing_spectrum import BASE, TOP, FPS
from .vocal_registers import _observe, _slices, _unison


def supports_edge(files, frames, main, pad, tracks, floor, backing, mixed, check):
    """Test only the unassigned end of an already verified octave pair.

    The separator may lose the pad while the unsplit contour still tracks
    it. Neither that contour nor a strong second harmonic suffices alone.
    Keep the register decision fixed and require fresh independent tuning.
    """
    voice, mix = files
    rate = voice.samplerate
    hop = rate // FPS
    low = min(main, pad)
    if (not 40 <= low < 74 or abs(main-pad) != 12 or max(main, pad) > TOP
            or not 12000 <= rate <= 96000 or rate % FPS or mix.samplerate != rate
            or voice.channels != 2 or mix.channels != 2 or len(frames) < 3 or frames[0] < 2
            or (frames[-1]+2)*hop > min(voice.frames, mix.frames) or np.any(np.diff(frames) != 1)):
        return False
    live = tracks['backing'][frames, pad-BASE] >= floor
    if 'instrument' in tracks:
        live &= tracks['backing'][frames, pad-BASE] >= .3*tracks['instrument'][frames, pad-BASE]
    for track in ('vocals', 'original'):
        for pitch in (main, pad):
            live &= tracks[track][frames, pitch-BASE] >= floor
    heard = live & ((abs(backing[frames]-pad) < .6) | (abs(mixed[frames]-pad) < .6))
    if (live.mean() < .9 or heard.mean() < .7 or not heard[:2].any() or not heard[-2:].any()
            or np.diff(np.flatnonzero(heard)).max(initial=0) > 4):
        return False
    size = hop*4
    fft = 1 << (size*2-1).bit_length()
    blocks, original = [], []
    for k in range(0, len(frames), 64):
        check()
        count = min(len(frames)-k, 64)
        spectra = [_slices(f, (int(frames[k])-2)*hop, size, hop, count, fft) for f in files]
        args = np.arange(count), np.full(count, low), fft/rate
        blocks.append(_observe(*spectra, *args))
        original.append(_observe(spectra[1], spectra[1], *args))
    both, series, position, distinct, upper, _ = np.concatenate(blocks, axis=1)
    present, _, placed, _, higher, _ = np.concatenate(original, axis=1)
    same = upper == (main > pad)
    if (both & position & ~same).any() or (both & same).mean() < .6 or both.mean() < .8:
        return False
    witnesses = heard & both & series & same & distinct
    spatial = heard & both & position & same & present & placed & (higher == upper)
    if not spatial.any() or witnesses.sum() < max(2, .12*len(frames)):
        return False
    return not _unison(voice, low, main > pad, frames[0]/FPS, (frames[-1]+1)/FPS, shared=True)


def _runs(vocal, backing, on_guide, high):
    both, series, position, distinct, upper, sustain = vocal
    shared, harmonics, placed, separate, above, sounding = backing
    pair = both & shared
    forward = (upper == high) & (above == high)
    opposite = (position & (upper != high)) | (placed & (above != high))
    active = pair & forward & sustain & sounding
    aligned = active & on_guide
    spatial = aligned & position & placed
    independent = aligned & series & harmonics & distinct & separate
    witnesses = spatial & independent
    hits = np.flatnonzero(active)
    # One masked FFT window may interrupt the evidence, never a breath.
    for run in np.split(hits, np.flatnonzero(np.diff(hits) > 4)+1):
        if len(run) < FPS:
            continue
        a, b = int(run[0]), int(run[-1])+1
        x = slice(a, b)
        if (np.any(opposite[x] & pair[x]) or pair[x].mean() < .85 or aligned[x].mean() < .65
                or independent[x].sum() < 6 or witnesses[x].sum() < 4
                or (spatial[x].mean() < .20 and independent[x].mean() < .25)):
            continue
        yield a, b, dict(supportFrames=int(pair[x].sum()), pairedFrames=int(spatial[x].sum()),
                         sharedFrames=int(aligned[x].sum()), distinctFrames=int(witnesses[x].sum()))


def _resolved(file, low, high, start, end):
    """Check a sustained release over a longer window than a vocal attack.

    A second group singing the *same* pitch can have different vibrato,
    tuning and stereo position. Require the two fundamentals to resolve
    along with their own harmonics. At half the high singer's pitch, the
    odd harmonics of a brighter unison singer must be absent.
    """
    rate = file.samplerate
    file.seek(round(start*rate))
    x, y = file.read(round((end-start)*rate), dtype='float32', always_2d=True).T
    centre, wide = x+y, x-y
    signals = (wide, centre) if high else (centre, wide)
    size = next_fast_len(3*len(x), real=True)
    window = np.hanning(len(x)).astype('float32')
    bottom, top = abs(rfft(np.stack(signals)*window, size, workers=1))
    k = 440*2**((low-69)/12)*size/rate

    def frequency(spectrum, partial):
        left = round(k*partial*.97)
        peak = left+np.argmax(spectrum[left:round(k*partial*1.03)])
        a, b, c = spectrum[peak-1:peak+2]
        return (peak+.5*(c-a)/max(1.e-12, 2*b-a-c))/partial

    f, third = frequency(bottom, 1), frequency(bottom, 3)
    g, fourth = frequency(top, 2), frequency(top, 4)
    # Units are Fourier bins of the unpadded recording. Peaks within a
    # family agree to half a bin. Separate families need three bins.
    bin_width = size/len(x)
    if (abs(f-third) > .5*bin_width or 2*abs(g-fourth) > .5*bin_width
            or abs(fourth-third) < 3*bin_width):
        return False
    lower = bottom[np.rint(third*np.array([1, 3])).astype(int)]
    upper = top[np.rint(fourth*np.arange(1, 9)).astype(int)]
    peak = max(upper[1], upper[3])
    return (peak > 0 and lower.min() > .075*peak and min(upper[1], upper[3]) > .2*peak
            and max(upper[5], upper[7]) > .075*peak and upper[::2].max() < .125*peak)


def _observations(files, low, high, guide, present, start, stop, check):
    rate = files[0].samplerate
    hop = rate//FPS
    size = hop*4
    fft = 1 << (size*2-1).bit_length()
    first = max(2, int(np.ceil(start*FPS)))
    last = min(int(np.floor(stop*FPS)), min(f.frames for f in files)//hop-1, len(guide))
    if last-first < FPS:
        return
    blocks = []
    for k in range(first, last, 64):
        check()
        count = min(last-k, 64)
        voice, mix, backing = [_slices(f, (k-2)*hop, size, hop, count, fft) for f in files]
        args = np.arange(count), np.full(count, low), fft/rate
        blocks.append([_observe(stem, mix, *args) for stem in (voice, backing)])
    voice, backing = np.concatenate(blocks, axis=2)
    sustained = present[first:last] & voice[5] & backing[5] & (voice[4] == high) & (backing[4] == high)
    for a, b, counts in _runs(voice, backing, guide[first:last], high):
        t, u = (first+a)/FPS, (first+b)/FPS
        # The first admissible FFT centre can be almost 40 ms after the
        # guide. Rounding that centre inwards *again* moves a simultaneous
        # entrance a whole sixteenth. Test a window centred on the actual
        # boundary in all three recordings. It contributes no extra vote.
        if (a == 0 and 0 < t-start < 1/FPS and guide[first]
                and _at_boundary(files, start, low, high, hop, fft)):
            t = start
        # A release is additional evidence only if the principal continues
        # without the pair. Never connect two attacks across a breath.
        tail = b
        for i in np.flatnonzero(sustained[b:])+b:
            if i-tail >= 4 or (voice[0, i] and backing[0, i]):
                break
            tail = int(i)+1
        end = (first+tail)/FPS
        stems = (files[0], files[2])
        if tail-b >= .4*FPS and sustained[b:tail].mean() >= .75:
            # A single bright voice at the release can disprove the whole
            # hypothesis, even if phase was obscured while others sang.
            if any(_unison(f, low, high, u, end, alone=True) for f in stems):
                continue
            if end-t <= 6 and all(_resolved(f, low, high, t, end) for f in files):
                yield t, end, counts
                continue
        if not any(_unison(f, low, high, t, u, shared=True) for f in stems):
            yield t, u, counts


def _at_boundary(files, start, low, high, hop, fft):
    rate = files[0].samplerate
    pos = round(rate*start) - 2*hop
    if pos < 0:
        return False
    voice, mix, backing = [_slices(f, pos, 4*hop, hop, 1, fft) for f in files]
    for spec in (voice, backing):
        both, series, placed, distinct, upper, sustain = _observe(
            spec, mix, np.array([0]), np.array([low]), fft/rate)
        if not (both[0] and series[0] and sustain[0] and upper[0] == high and (distinct[0] or placed[0])):
            return False
    return True


def measure(directory, candidates, tracks, contour, floor, origin, beat, check):
    """Return at most one contiguous, inward-quantized hold per guide."""
    if not candidates:
        return

    def present(pitch):
        col = pitch-BASE
        live = np.ones(len(contour), dtype=bool)
        for channel in ('vocals', 'original', 'backing'):
            live &= tracks[channel][:, col] >= floor
        if 'instrument' in tracks:
            live &= tracks['backing'][:, col] >= .30*tracks['instrument'][:, col]
        return live

    with (sf.SoundFile(directory/'stem-vocals.wav') as vocals,
          sf.SoundFile(directory/'analysis.wav') as mix,
          sf.SoundFile(directory/'stem-backing.wav') as backing):
        files = (vocals, mix, backing)
        rate = vocals.samplerate
        if (not 12000 <= rate <= 96000 or rate % FPS or
                any(f.channels != 2 or f.samplerate != rate or abs(f.frames-vocals.frames) > rate*.05
                    for f in files)):
            return
        for n in candidates:
            q = n['midi']
            if not BASE <= q <= TOP:
                continue
            start = max(n['sourceStartMs']/1000, origin+n['start']*beat)
            stop = min(n['sourceEndMs']/1000, origin+(n['start']+n['duration'])*beat)
            choices = []
            guide = (abs(contour-q) <= .55) & present(q)
            for p in (q-12, q+12):
                low = min(p, q)
                if not 40 <= low < 74 or max(p, q) > TOP:
                    continue
                principal = present(p)
                live = guide & principal
                for t, u, counts in _observations(files, low, p > q, live, principal, start, stop, check):
                    a = float(np.ceil((t-origin)*4/beat-1e-5)/4)
                    b = float(np.floor((u-origin)*4/beat+1e-5)/4)
                    if b-a < .5:
                        continue
                    note = dict(id='stereo-'+n['id'], midi=p, start=a, duration=b-a,
                                sourceStartMs=round(1000*t), sourceEndMs=round(1000*u),
                                supportFrames=counts['supportFrames'], pairedFrames=counts['pairedFrames'])
                    register = dict(main=p, guideId=n['id'], sharedFrames=counts['sharedFrames'],
                                    distinctFrames=counts['distinctFrames'])
                    choices.append((note, register))
            # Conflicting registers within a purportedly single pad are ambiguous.
            if len({note['midi'] for note, _ in choices}) == 1:
                yield max(choices, key=lambda v: v[1]['sharedFrames'])
