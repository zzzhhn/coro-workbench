"""Recover repeated sung phrases obscured by cancellation in the mono fold-down."""
from __future__ import annotations

import math

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly


def stereo_witness(path, check, min_width=1.05):
    """Measure stereo width in streaming blocks before running any pitch estimation."""
    if not path.is_file() or path.is_symlink():
        return None
    with sf.SoundFile(path) as audio:
        rate = audio.samplerate
        if audio.channels != 2 or rate % 100 or audio.frames > rate * 3600:
            return None
        hop = rate // 100
        middle, side = [], []
        for block in audio.blocks(blocksize=rate*15, dtype='float32', always_2d=True):
            check()
            left, right = block[:len(block)//hop*hop].T
            for out, y in ((middle, left+right), (side, left-right)):
                out.append(.5*np.sqrt(np.mean(y.reshape(-1, hop)**2, axis=1)))
        if not side:
            return None
        m, s = np.concatenate(middle), np.concatenate(side)
        if np.count_nonzero((s > np.maximum(1e-4, min_width*m))) < 150:
            return None
    return m, s


def _periods(path, a, b):
    import librosa
    with sf.SoundFile(path) as audio:
        rate = audio.samplerate
        audio.seek(round(a*rate))
        left, right = audio.read(round((b-a)*rate), dtype='float32', always_2d=True).T
    ratio = math.gcd(rate, 12000)
    signal = resample_poly((left-right)*.5, 12000//ratio, rate//ratio)
    size, hop = 1200, 240
    hz = librosa.yin(signal, fmin=65, fmax=800, sr=12000, frame_length=size, hop_length=hop)
    frames = librosa.util.frame(np.pad(signal, size//2), frame_length=size, hop_length=hop).T
    pitch = 69+12*np.log2(hz/440)
    for i, frame in enumerate(frames):
        lag = round(12000/hz[i])
        u, v = frame[:-lag], frame[lag:]
        if np.dot(u, v) < .66*(np.linalg.norm(u)*np.linalg.norm(v) + 1e-7):
            pitch[i] = np.nan
    return a + np.arange(len(hz))*.02, pitch


def _level(track, a, b):
    body = track[round(100*a):round(100*b)]
    return float(np.sqrt(np.mean(body**2))) if len(body) else 0.


def stereo_returns(path, rows, printed, eligible, recording, volume, low, high, beat, check):
    """One previously heard entrance must corroborate a repeated side-dominant passage."""
    if len(eligible) < 4:
        return []
    try:
        levels = stereo_witness(path, check)
    except (OSError, sf.LibsndfileError):
        return []
    if levels is None:
        return []
    middle, side = levels
    groups, run = [], []
    for i, row in enumerate(rows):
        a, b = row['start'], row['end']
        level = _level(side, a, b)
        wide = (row['note'].get('vocalDelivery') != 'spoken' and low-4 <= row['midi'] <= high+4
                and level >= max(.58*volume, .95*_level(middle, a, b), .2*_level(recording, a, b)))
        if run and (not wide or a-rows[run[-1]]['end'] > .5*beat):
            run = []
        if wide:
            if not run:
                groups.append(run)
            run.append(i)
    statements = []
    for run in groups:
        a, b = rows[run[0]]['start'], rows[run[-1]]['end']
        if len(run) < 3 or b-a < 3*beat or _level(side, a, b) < 1.1*_level(middle, a, b):
            continue
        check()
        try:
            _, pitches = _periods(path, a, b)
        except (ValueError, RuntimeError, OSError, ImportError):
            continue
        voiced = pitches[np.isfinite(pitches)]
        if len(voiced) < .68*len(pitches):
            continue
        center = float(np.median(voiced))
        if (not low-1 <= center <= high+1 or np.mean(np.abs(voiced-center) <= 4) < .55
                or abs(center - np.median([rows[i]['midi'] for i in run])) > 2.5):
            continue
        statements.append(dict(a=a, length=b-a, pitch=center, run=run,
                               anchored=any(rows[i]['note']['id'] in printed for i in run)))
    restores = []
    for item in statements:
        def echoes(other):
            distance = abs(other['a']-item['a'])/beat
            end_gap = abs((other['a']+other['length'])-(item['a']+item['length']))/beat
            return (distance >= 4 and min(abs(g-round(g)) for g in (distance, end_gap)) <= .25
                    and .65 < other['length']/item['length'] < 1.55
                    and abs(other['pitch']-item['pitch']) < 2.5)
        matches = [s for s in statements if echoes(s)]
        if not matches or not any(s['anchored'] for s in [item, *matches]):
            continue
        found = [i for i in item['run'] if i in eligible]
        if len(found) < 2 or found[-1]-found[0]+1 != len(found):
            continue
        restored = [rows[i] for i in found]
        restores.append((restored, dict(method='stereo-return', startSeconds=restored[0]['start'],
                         endSeconds=restored[-1]['end'], noteCount=len(found), relatedStatements=len(matches),
                         centerMidi=round(item['pitch'], 2))))
    return restores
