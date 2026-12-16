"""Raw vocal evidence saved beside a GAME upload; never read by notation.

- ``game/align.json``: official GAME align over SOFA word regions, only when
  the user supplied LRC (known lyrics). Without lyrics no word boundaries
  exist, so align is recorded as skipped rather than guessed from ASR.
- ``game/syllable-boundary.npz``: SOFA's text-free phone-boundary posterior
  over the GAME silence-sliced chunks (audio only).

Both are recognition-layer evidence for later fusion experiments. Failures
are recorded and do not change the score.
"""
from __future__ import annotations

import math

VERSION = 'game-align-evidence-2'
FRAME_CLOCK = 'game-owned-frames-1'


def align_regions(alignment: dict) -> list[dict]:
    """Contiguous word regions for GAME align from SOFA phones.

    Silence/breath (SP) phones become unvoiced regions and each syllable one
    voiced region. LRC sentence windows overlap by design, so touching
    sentences are clipped at their midpoint: no audio span is aligned twice.
    """
    segments = []
    for segment in alignment['segments']:
        words = []
        for phone in segment['phones']:
            key = ('sp', len(words)) if phone['wordIndex'] < 0 else ('w', phone['wordIndex'])
            if words and words[-1]['key'] == key and key[0] == 'w':
                words[-1]['end'] = phone['end']
            else:
                words.append({'key': key, 'start': phone['start'], 'end': phone['end'], 'voiced': key[0] == 'w'})
        for a, b in zip(words, words[1:]):
            b['start'] = a['end']
        rows = [{'start': w['start'], 'end': w['end'], 'voiced': w['voiced'],
                 **({'wordIndex': w['key'][1]} if w['voiced'] else {})}
                for w in words if w['end'] > w['start'] + 1e-6]
        if rows:
            segments.append({'id': segment['id'], 'text': segment['text'], 'words': rows})
    for previous, following in zip(segments, segments[1:]):
        a, b = previous['words'], following['words']
        if a and b and a[-1]['end'] > b[0]['start']:
            cut = (a[-1]['end'] + b[0]['start']) / 2
            previous['words'] = [dict(w, end=min(w['end'], cut)) for w in a if w['start'] < cut - 1e-6]
            following['words'] = [dict(w, start=max(w['start'], cut)) for w in b if w['end'] > cut + 1e-6]
    return [s for s in segments if s['words']]


def chunk_windows(raw: dict) -> list[list[float]]:
    """GAME context bounds, followed by absolute ownership bounds when available."""
    result = []
    for segment in raw.get('segments', []):
        start = segment['offsetSeconds']
        row = [start, start + segment['durationSeconds']]
        if 'ownedOnsets' in segment:
            lo, hi = segment['ownedOnsets']
            row.extend([start + lo, start + hi])
        result.append(row)
    return result


def boundary_windows(rows):
    """Reject overlapping owners; do not manufacture a clock by sorting model frames."""
    windows = []
    for row in rows:
        if (not isinstance(row, (list, tuple)) or len(row) not in (2, 4)
                or not all(type(x) in (int, float) and math.isfinite(x) for x in row)):
            raise ValueError('Invalid boundary window')
        start, end = row[:2]
        lo, hi = row[-2:]
        # GAME stores the context duration as float32 and the owned core as float64.
        if not 0 <= start < end or lo < start - 1e-5 or hi > end + 1e-5:
            raise ValueError('Owned frames outside GAME context')
        lo, hi = max(start, lo), min(end, hi)
        if windows:
            previous_end = windows[-1][3]
            if lo < previous_end - 1e-5:
                raise ValueError('Overlapping text-free boundary evidence has no unique owner')
            lo = max(lo, previous_end)
        if not lo < hi:
            raise ValueError('Empty boundary owner')
        windows.append((start, end, lo, hi))
    return windows
