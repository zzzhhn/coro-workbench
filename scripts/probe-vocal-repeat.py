"""Audition a repeated layer under a different foreground, offline and read only.

Use two windows of ONE vocal stem and, if available, a nearby control for
each occurrence (a similar bed without the layer in question). Only a mask
learned from their overlap crosses between windows. The returned samples
are always from the second window. An instrument can repeat too.
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.ndimage import uniform_filter
from scipy.signal import istft, stft


_WINDOW = dict(nperseg=4096, noverlap=3584)


def _smooth(x):
    return uniform_filter(x, (3, 10))


def _coherence(x, y):
    # Local complex correlation. Energy floors also prevent roundoff in
    # empty bins from supporting a match.
    xx = np.maximum(_smooth(abs(x) ** 2), 1e-11)
    yy = np.maximum(_smooth(abs(y) ** 2), 1e-11)
    return _smooth(x * y.conj()) / np.sqrt(xx * yy)


def _contrast(x, background):
    spectrum = stft(x, **_WINDOW)[2]
    if background is None:
        return spectrum
    bed = stft(background, **_WINDOW)[2]
    relative = np.minimum(1., abs(bed) / np.maximum(abs(spectrum), 1e-7))
    coherence = np.minimum(1., abs(_coherence(spectrum, bed)))
    return spectrum * (1 - .982 * relative ** 1.2) * (1 - (.987 * coherence) ** 3)


def _shift(x, lag):
    if x is None or lag == 0:
        return x
    if lag > 0:
        return np.pad(x[:-lag], (lag, 0))
    return np.pad(x[-lag:], (0, -lag))


def _lag(reference, target, rate):
    # Partially whiten the correlation so one sustained pitch doesn't
    # dominate the alignment. Never wrap the clip around an edge.
    n = 1 << (2 * len(reference) - 1).bit_length()
    # The cut edges of two clean sinusoids otherwise produce an
    # artificial broadband match at zero, even for unrelated tones.
    taper = np.ones(len(reference))
    ramp = np.sin(np.linspace(0, np.pi / 2, round(.06 * rate))) ** 2
    taper[:len(ramp)], taper[-len(ramp):] = ramp, ramp[::-1]
    x = np.fft.rfft(reference * taper, n)
    y = np.fft.rfft(target * taper, n)
    energy = abs(x) * abs(y)
    hz = np.fft.rfftfreq(n, 1 / rate)
    band = (hz > 300) & (hz < 7500)
    scale = max(np.percentile(energy[band], 72), 1e-6)
    weights = band / (.75 * scale + energy) ** .83
    r = round(rate * .018)
    # Do not whiten numerical noise far below the dominant tone.
    weights[energy < energy.max() * 1e-6] = 0
    v = np.fft.irfft(y * x.conj() * weights, n)
    scores = np.r_[v[-r:], v[:r + 1]]
    peak = int(scores.argmax())
    neighbours = scores[abs(np.arange(len(scores)) - peak) > rate * .001]
    separation = scores[peak] / max(neighbours.max(), 1e-9)
    spread = (scores[peak] - np.median(scores)) / max(neighbours.std(), 1e-9)
    return peak - r, float(separation), float(spread)


def compare(reference, target, sample_rate, reference_bed=None, target_bed=None):
    """Return a mono excerpt and diagnostic fields, or silence on weak evidence."""
    if not 16000 <= sample_rate <= 48000 or not sample_rate <= len(target) <= 10 * sample_rate:
        raise ValueError('Expected one to ten seconds at 16 to 48 kHz')
    for clip in (reference, target, reference_bed, target_bed):
        if clip is not None and (clip.shape != (len(target),) or not np.isfinite(clip).all()):
            raise ValueError('All clips must be finite mono arrays of equal length')
    a = _contrast(reference, reference_bed)
    b = _contrast(target, target_bed)
    lag, ratio, spread = _lag(istft(a, **_WINDOW)[1], istft(b, **_WINDOW)[1], sample_rate)
    a = _contrast(_shift(reference, lag), _shift(reference_bed, lag))
    # Require matching phase, not just the same frequency. Never import a
    # note from the reference, even where the new foreground was silent.
    overlap = _coherence(b, a).real
    balance = np.clip(2 * abs(a) / (abs(b) + 1e-7), 0., 1.)
    common = b * np.clip((overlap - .14) / .65, 0., 1.) ** 1.6 * balance
    bins = np.fft.rfftfreq(_WINDOW['nperseg'], 1 / sample_rate)
    band = (bins >= 270) & (bins <= 6400)

    def powers(spec):
        power = np.sum(abs(spec[band]) ** 2, axis=0)
        return np.array([chunk.sum() for chunk in np.array_split(power, 16)])

    shared, total = powers(common), powers(b)
    # A single clap, or a narrow stationary tone with many equally good
    # alignments, cannot qualify a phrase. These are review heuristics.
    supported = (shared > .10 * total) & (total > max(total.max() * .002, 1e-7))
    usable = bool(spread >= 5 and ratio >= 1.25 and np.count_nonzero(supported) >= 3
                  and abs(lag) < round(.018 * sample_rate))
    report = dict(reviewOnly=True, suggested=usable, lagSamples=lag,
                  peakToNext=round(ratio, 3), peakToSpread=round(spread, 3),
                  supportedSlices=supported.tolist())
    if not usable:
        return np.zeros_like(target), report
    return istft(common, **_WINDOW)[1][:len(target)], report


def audition(path, output, *, reference, target, duration, reference_bed=None, target_bed=None):
    starts = dict(reference=reference, target=target, reference_bed=reference_bed, target_bed=target_bed)
    with sf.SoundFile(path) as f:
        rate = f.samplerate
        if not (1 <= duration <= 10 and 16000 <= rate <= 48000 and f.channels in (1, 2)):
            raise ValueError('Need mono or stereo audio at 16 to 48 kHz and one to ten seconds')
        n = round(duration * rate)
        clips = {}
        positions = {}
        for name, t in starts.items():
            if t is None:
                continue
            if not math.isfinite(t) or t < 0 or t > (len(f) - n) / rate:
                raise ValueError('Excerpt outside recording')
            offset = round(t * rate)
            if any(abs(offset - old) < n for old in positions.values()):
                raise ValueError('Use distinct, non-overlapping excerpts')
            positions[name] = offset
            f.seek(offset)
            clips[name] = f.read(n, dtype='float32', always_2d=True).mean(axis=1)
    common, result = compare(**clips, sample_rate=rate)
    result.update(sampleRate=rate, startSamples=positions, frames=n)
    output.mkdir(parents=True, exist_ok=False)
    if result['suggested']:
        # Float WAV keeps the two excerpts additive, with no normalization.
        for name, data in [('shared', common), ('residual', clips['target'] - common)]:
            sf.write(output / (name + '.wav'), data, rate, subtype='FLOAT')
    (output / 'review.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('path', type=Path)
    parser.add_argument('output', type=Path)
    for name in ('reference', 'target', 'duration', 'reference-bed', 'target-bed'):
        parser.add_argument('--' + name, type=float, required='bed' not in name, metavar='SECONDS')
    print(json.dumps(audition(**vars(parser.parse_args())), allow_nan=False))
