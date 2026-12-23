#!/usr/bin/env python3
"""Read-only listening cues for one or more automatic scores of the same recording.

The first job supplies the reference stems for every version. They are estimates,
not annotations. This diagnostic never feeds the transcriber or changes a note.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import median_filter
from scipy.signal import butter, find_peaks, sosfiltfilt

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server.analysis_lock import hold
from server.stem_signal import samples


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_job(folder):
    request = json.loads((folder / 'request.json').read_text())
    status = json.loads((folder / 'status.json').read_text())
    if status.get('status') != 'complete' or status.get('id') != request['id']:
        raise ValueError('Use a completed import')
    project = json.loads((folder / 'project.json').read_text())
    uploaded = folder / request['input']
    if (project['id'] != request['id'] or uploaded.parent != folder or uploaded.is_symlink()
            or digest(uploaded) != request['uploadSha256']):
        raise ValueError('Upload or project does not match the job receipt')
    if project.get('tempoChanges') or project.get('tempoMap'):
        raise ValueError('Use an unedited, constant-tempo audio import')
    return project, (request['uploadSha256'], digest(folder / 'analysis.wav'))


def events(project, role):
    seconds = 60 / project['tempo']
    zero = project['originalAudio']['offsetSeconds']
    return sorted((zero + n['start'] * seconds, zero + (n['start'] + n['duration']) * seconds,
                   n['midi'], n['velocity'])
                  for part in project['parts'] if part['role'] == role for n in part['notes']
                  if n.get('midi') is not None and n['velocity'] > 0 and n.get('vocalDelivery') != 'spoken')


def guide(stem, bass):
    """Find stable periodic frames without reading any score or GAME/FCPE output."""
    import librosa

    rate, hop = 8000, 80
    low, high, frame = (25, 186, 1536) if bass else (82, 850, 512)
    band = [22, 520] if bass else [70, 2500]
    x = samples(stem, rate).astype('float64')
    if len(x) < frame:
        return None
    x = sosfiltfilt(butter(3, band, btype='bandpass', fs=rate, output='sos'), x)
    f0 = librosa.yin(x, sr=rate, fmin=low, fmax=high, frame_length=frame, hop_length=hop, trough_threshold=.12)
    pitch = 69 + 12 * np.log2(f0 / 440)
    padded = np.pad(x, frame // 2)
    power, corr = np.zeros_like(f0), np.zeros_like(f0)
    for start in range(0, len(f0), 512):
        region = slice(start, min(len(f0), start + 512))
        at = hop * np.arange(region.start, region.stop)[:, None] + frame // 4 + np.arange(frame // 2)
        lag = np.rint(rate / f0[region]).astype(int)[:, None]
        a, b = padded[at - lag // 2], padded[at + lag - lag // 2]
        u, v = (a * a).sum(axis=1), (b * b).sum(axis=1)
        corr[region] = (a * b).sum(axis=1) / np.sqrt((u + 1.e-10) * (v + 1.e-10))
        power[region] = 10 * np.log10((u + v) / frame + 1.e-14)
    stable = np.maximum(abs(pitch - np.roll(pitch, 2)), abs(pitch - np.roll(pitch, -2))) < .48
    stable[:2] = stable[-2:] = False
    valid = (corr > .8) & (power > max(-62, np.percentile(power, 94) - 23)) & stable
    return np.arange(len(f0)) * hop / rate, pitch, valid, power


def stable_entries(track, bass):
    """Independent control points. A landing can lag the consonant or pick attack."""
    t, pitch, valid, power = track
    center = median_filter(pitch, size=5)
    nearest = np.rint(center)
    labels = np.where(valid & (abs(center - nearest) < .45), nearest, -1).astype(int)
    points = []
    for key in np.unique(labels[labels >= 0]):
        idx = np.flatnonzero(labels == key)
        # A few unstable frames during a held vowel do not create a new attack.
        for run in np.split(idx, np.flatnonzero(np.diff(idx) > 4) + 1):
            first, last = run[0], run[-1]
            if len(run) < (16 if bass else 10) or len(run) < .74 * (last - first + 1):
                continue
            if np.median(abs(pitch[run] - key)) > .26:
                continue
            span = labels[first:last + 1]
            if np.count_nonzero((span >= 0) & (span != key)) > 1:
                continue
            prev = slice(max(0, first - 12), first)
            if np.count_nonzero(labels[prev] == key) >= 2:
                continue
            step = any(n >= 0 and n != key and np.count_nonzero(labels[prev] == n) >= 4
                       for n in np.unique(labels[prev]))
            attack = first < 4 or power[prev].min() <= np.median(power[run[:8]]) - 6
            if step or attack or np.count_nonzero(valid[prev]) <= 2:
                points.append((float(t[first]), int(key)))
    return sorted(points)


def match_entries(notes, points):
    """For each pitch, pair ordered times once within 80 ms, earliest first."""
    tolerance = .08 + 1e-8  # inclusive boundary on a seconds clock
    starts = {}
    for start, _, pitch, _ in notes:
        starts.setdefault(pitch, []).append(start)
    offsets = {}
    hits = 0
    for time, pitch in points:
        times = starts.get(pitch, [])
        i = offsets.get(pitch, 0)
        while i < len(times) and times[i] < time - tolerance:
            i += 1
        if i < len(times) and times[i] <= time + tolerance:
            i += 1
            hits += 1
        offsets[pitch] = i
    return dict(checked=len(points), matched80ms=hits)


def cues(times, failed, seconds=12):
    """Worst sufficiently covered windows, in recording seconds."""
    if not len(times):
        return []
    bin_ids = (times / seconds).astype(int)
    counts = np.bincount(bin_ids)
    misses = np.bincount(bin_ids[failed], minlength=len(counts))
    return [{'start': int(i * seconds), 'misses': int(misses[i]), 'checked': int(counts[i])}
            for i in np.argsort(-misses, kind='stable') if misses[i] and counts[i] >= 4][:4]


def tonal_check(notes, track):
    if track is None or track[2].sum() < 100:
        return {'status': 'insufficient', 'events': len(notes)}
    t, f, valid, power = track
    sounding, agrees = np.zeros_like(valid), np.zeros_like(valid)
    for start, stop, pitch, _ in notes:
        a, b = np.searchsorted(t, [start, stop])
        sounding[a:b] = True
        agrees[a:b] |= abs(f[a:b] - pitch) <= .60
    # A separate screen for false entries. Do not call an unsteady vowel silent.
    quiet = power < min(-55, np.percentile(power, 94) - 38)
    return dict(events=len(notes), stableSeconds=round(float(valid.sum()) / 100, 2),
                coverage=round(float(sounding[valid].mean()), 4),
                agreement=round(float(agrees[valid].mean()), 4),
                quietSeconds=round(float(quiet.sum()) / 100, 2),
                soundingOverQuietSeconds=round(float((sounding & quiet).sum()) / 100, 2),
                checkWindows=cues(t[valid], ~agrees[valid]))


def drum_peaks(stem):
    rate, hop = 22050, 220
    x = samples(stem, rate)
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, 512), 1024)[::hop]
    if len(frames) < 4:
        return np.array([])
    # Retain only two previous spectra between blocks, even for long recordings.
    flux = []
    window = np.hanning(1024)
    for i in range(0, len(frames) - 2, 256):
        spec = np.log1p(abs(rfft(frames[i:i+258] * window, axis=1)))
        flux.extend(np.sqrt(np.mean(np.maximum(0, spec[2:] - spec[:-2]) ** 2, axis=1)))
    level = np.percentile(flux, 99)
    peaks = find_peaks(flux, distance=10, prominence=level * .24, height=level * .38)[0]
    return (peaks + 1) * hop / rate


def near(times, target):
    # Sorted inputs. One acoustic peak can confirm a stack of simultaneous hits.
    padded = np.r_[-np.inf, target, np.inf]
    idx = np.searchsorted(padded, times)
    return np.minimum(times - padded[idx-1], padded[idx] - times) <= .06


def drum_check(notes, peaks):
    if len(peaks) < 4:
        return {'status': 'insufficient', 'events': len(notes)}
    ticks = np.unique([t for t, *_ in notes])
    loud = np.array([t for t, _, _, v in notes if v >= .60])
    hit = near(peaks, ticks)
    return dict(events=len(notes), onsets=len(ticks), strong=len(peaks), covered=int(hit.sum()),
                loud=len(loud), unsupportedLoud=int((~near(loud, peaks)).sum()), checkWindows=cues(peaks, ~hit))


def compare(folders):
    scores, sources = zip(*(read_job(folder) for folder in folders))
    if len(set(sources)) > 1:
        raise ValueError('Compare the same upload and decoded time window')
    outputs = [{'job': p['id']} for p in scores]
    hashes = {}
    for role, part in [('lead', 'lead'), ('bass', 'bass'), ('percussion', 'drums')]:
        path = folders[0] / f'stem-{part}.wav'
        if not path.is_file():
            for row in outputs:
                row[role] = {'status': 'missing'}
            continue
        hashes[part] = digest(path)
        drum = role == 'percussion'
        check = drum_check if drum else tonal_check
        track = drum_peaks(path) if drum else guide(path, role == 'bass')
        points = stable_entries(track, role == 'bass') if not drum and track is not None else []
        for score, row in zip(scores, outputs):
            notes = events(score, role)
            row[role] = check(notes, track)
            if points and 'agreement' in row[role]:
                row[role]['stableEntries'] = match_entries(notes, points)
    return dict(metric='stem-windows-2', upload=sources[0][0], stems=hashes,
                scope='Estimated stems only. Windows are 12s. Pitch counts frames. Percussion counts attacks, not kit labels.',
                results=outputs)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('jobs', type=Path, nargs='+', help='Completed job directories, reference first')
    args = parser.parse_args()
    with hold():
        print(json.dumps(compare(args.jobs), indent=2, allow_nan=False))
