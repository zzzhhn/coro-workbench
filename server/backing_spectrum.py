"""Small, temporary vocal spectra on the original recording clock.

KARA2 may put parts of both voices in its lead estimate. Keep stereo sides
through the peak search, and retain the pre-split vocal signal as a witness.
No images, audio or per-frame arrays are written into the score.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
from scipy.fft import rfft

from . import config

FPS = 25
RATE = 12000
HOP = RATE // FPS
WINDOW = 4 * HOP
FFT_SIZE = 4096
BASE, TOP = 36, 88
WINDOW_FN = np.hanning(WINDOW).astype(np.float32)


def backing_contour(directory):
    """Read the partner pitch only if it belongs to this transcription."""
    from .separator_stems import file_sha256
    from .storage import read_json

    folder = directory/'backing'
    path = folder/'vocals-fcpe.npz'
    if read_json(folder/'score-evidence.json').get('contourSha256') != file_sha256(path):
        raise ValueError('Missing or stale singing partner contour')
    with np.load(path, allow_pickle=False) as stored:
        result = {key: stored[key] for key in ('time', 'f0', 'activation')}
    # Reject broken time axes before any optional phrase correction begins.
    _check_clock(result)
    return result


def sustained_100hz(mask, seconds):
    """Require a continuous run. Separate fragments do not add up."""
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return bool(np.any(edges[1::2]-edges[::2] >= round(100*seconds)))


def _check_clock(contour):
    times, f0, activation = (contour[k] for k in ('time', 'f0', 'activation'))
    if (times.ndim != 1 or not len(times) or times.shape != f0.shape or f0.shape != activation.shape
            or not np.isfinite(times).all() or np.any(np.diff(times) <= 0)):
        raise ValueError('Invalid pitch clock')
    return times, f0, activation


def pitch_at(contour, grid):
    """Nearest voiced observations on the recording clock, never across a gap."""
    times, f0, activation = _check_clock(contour)
    idx = np.clip(np.searchsorted(times, grid), 0, len(times)-1)
    idx -= (idx > 0) & (np.abs(times[idx]-grid) > np.abs(times[idx-1]-grid))
    voiced = ((np.abs(times[idx]-grid) <= .015) & (activation[idx] >= .5) & np.isfinite(activation[idx])
              & (f0[idx] > 0) & np.isfinite(f0[idx]))
    return np.where(voiced, 69+12*np.log2(np.maximum(1, f0[idx])/440), np.nan)


def _spectrum(samples, check):
    """Interpolate actual local peaks, so a loud note doesn't fill adjoining bins."""
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(samples, WINDOW // 2), WINDOW)[::HOP]
    peaks = np.zeros((len(frames), TOP - BASE + 1), np.float32)
    for start in range(0, len(frames), 192):
        check()
        power = abs(rfft(frames[start:start + 192] * WINDOW_FN, FFT_SIZE, workers=1))[:, :480]
        middle = power[:, 1:-1]
        row, col = np.nonzero((middle > power[:, :-2]) & (middle >= power[:, 2:]) & (middle > .025))
        col += 1
        left, center, right = (np.log(np.maximum(1e-6, power[row, col + i])) for i in (-1, 0, 1))
        delta = .5 * (left - right) / np.minimum(-1e-5, left - 2 * center + right)
        midi = np.rint(69 + 12 * np.log2((col + delta) * RATE / FFT_SIZE / 440)).astype(int)
        use = (midi >= BASE) & (midi <= TOP)
        height = np.exp(center - .25 * (left - right) * delta)
        np.maximum.at(peaks, (row[use] + start, midi[use] - BASE), height[use])
    return peaks


def _audio(path: Path, seconds: float, delay: float, check):
    check()
    # Keep one consistent mid gain across all signals. ffmpeg's
    # default downmix can weight the same centre signal 3 dB louder.
    channels = 2
    raw = subprocess.check_output([
        config.binary('ffmpeg') or 'ffmpeg', '-nostdin', '-v', 'error', '-threads', '1',
        '-protocol_whitelist', 'file,pipe', '-i', str(path.resolve(strict=True)),
        '-t', str(seconds + abs(delay)), '-ac', str(channels), '-ar', str(RATE),
        '-f', 'f32le', '-'], timeout=90)
    samples = np.frombuffer(raw, '<f4').reshape(-1, channels)
    lag = round(delay * RATE)
    if lag:
        samples = np.pad(samples[max(0, -lag):], ((max(0, lag), 0), (0, 0)))
    return samples


def _width(side, check):
    """Upper partials left in the sides after taking out the vocal stem.

    Suppress wideband impulses and the few largest peaks (often a single
    note or one of its harmonics). This measures a change in texture only.
    """
    blocks = np.lib.stride_tricks.sliding_window_view(
        np.pad(side, WINDOW // 2), WINDOW)[::HOP]
    levels = np.zeros(len(blocks), np.float32)
    for i in range(0, len(blocks), 192):
        check()
        spec = abs(rfft(blocks[i:i+192] * WINDOW_FN, 2048, workers=1))[:, 172:680]
        narrow = np.maximum(0, spec - 2.8 * np.median(spec, axis=1)[:, None])
        peaks = np.partition(narrow, (-30, -3), axis=1)[:, -30:-3]
        levels[i:i+len(spec)] = np.sqrt((peaks ** 2).mean(axis=1))
    return levels


def read_tracks(*, original: Path, lead: Path, backing: Path, vocals: Path,
                instrument: Path | None = None, bass: Path | None = None, drums: Path | None = None,
                seconds: float, stem_delay: float = 0,
                check=lambda: None):
    """Positive delay means the same sound occurs later in the supplied original."""
    if not 0 < seconds <= config.MAX_DURATION_SECONDS + 1 or abs(stem_delay) > 5:
        raise ValueError('Invalid backing vocal analysis interval')
    signals = {}
    room = instrument is not None and bass is not None and drums is not None
    for name, path in [('original', original), ('vocals', vocals), ('instrument', instrument),
                       ('bass', bass), ('drums', drums), ('backing', backing), ('lead', lead)]:
        guide = name in ('bass', 'drums')
        if path is None or (guide and not room):
            continue
        try:
            pcm = _audio(path, seconds, 0 if name == 'original' else stem_delay, check)
        except (OSError, subprocess.SubprocessError):
            if not guide and name != 'instrument':
                raise
            # Loss of an accompaniment stem only rules out subtractive
            # listening. Do not discard the independent vocal observations.
            room = False
            continue
        mid = pcm.mean(axis=1)
        if not guide:
            signals[name] = _spectrum(mid, check)
        if name in ('original', 'backing', 'vocals'):
            side = .5 * (pcm[:, 0] - pcm[:, 1])
            np.maximum(signals[name], _spectrum(side, check), out=signals[name])
        # These signals can suggest a handoff or an answer. They NEVER
        # count as evidence of singing. Do not keep any waveform on disk.
        if room and name == 'original':
            bed, wide = mid, side
        elif room and name not in ('backing', 'lead'):
            stop = min(len(bed), len(mid))
            bed = bed[:stop]
            bed -= mid[:stop]
            if name == 'vocals':
                wide = wide[:stop]
                wide -= side[:stop]
                signals['width'] = _width(wide, check)
                del wide
            if name == 'drums':
                signals['residual'] = _spectrum(bed, check)
                del bed
        del pcm
    frames = min(len(signals[k]) for k in ('original', 'vocals', 'lead', 'backing'))
    # A partial optional take must never cut off the end of a vocal phrase
    # or be mistaken for a sudden change in the room at its last frame.
    if 'instrument' in signals and len(signals['instrument']) < frames:
        del signals['instrument']
    if 'residual' not in signals or len(signals['residual']) < frames:
        signals.pop('residual', None)
        signals.pop('width', None)
    return {k: data[:frames] for k, data in signals.items()}


def salience(*, original, lead, backing, vocals, instrument=None):
    """Relative support for a backing pitch, not a probability or a singer ID."""
    level = max(1e-3, float(np.percentile(lead.max(axis=1), 82)))
    floor = max(.15, .017 * level)
    lower = np.zeros_like(backing)
    lower[:, 12:] = backing[:, :-12]
    leakage = .15 * instrument if instrument is not None else 0.
    distinct = backing / (floor + backing + .4 * lead + leakage + .6 * lower)
    present = np.minimum(1, original / (.36 * backing + .5 * floor))
    relative = np.minimum(1, backing / (.43 * backing.max(axis=1, keepdims=True) + floor))
    audible = np.minimum(1, backing / (2.4 * floor))
    separated = distinct * np.sqrt(relative * present * audible)
    # The unsplit singer track can corroborate two *simultaneous* pitches.
    # It cannot independently authorize a run or a new singer.
    shared = np.minimum(vocals, original * 1.7) / (floor + leakage + .10 * level)
    return separated, np.minimum(1, shared)
