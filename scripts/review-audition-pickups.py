"""Read-only evidence for repeated eighth-note pickups placed on the barline.

    python scripts/review-audition-pickups.py arrangement.json --job data/JOB

The JSON output is a listening queue, never instructions to move written notes.
A mixed stem and its parent recording are correlated. Agreement rejects some
separation artefacts but cannot establish singer identity or transcribe words.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import sys

import numpy as np
import soundfile as sf


def _entries(project):
    """A repeated pitched figure, with space for a pickup in the same part."""
    meta = project.get('arrangement') or {}
    count = project['measures']
    mapping = meta.get('measureMap', range(1, count + 1))
    locks = meta.get('locks') or []
    bar = project['timeSignature'][0]
    sounding = defaultdict(list)
    for part in project['parts']:
        if part['role'] == 'percussion':
            continue
        for n in part['notes']:
            if n['midi'] is not None and n.get('vocalDelivery') != 'spoken' and n['velocity'] > 0:
                sounding[n['midi']].append((part['id'], n['start'], n['start'] + n['duration']))
    for part in project['parts']:
        if part['role'] not in ('lead', 'harmony'):
            continue
        notes = sorted(part['notes'], key=lambda n: n['start'])
        connected = {n[k] for n in notes for k in ('tieTo', 'slurTo') if n.get(k)}
        onsets = Counter(round(n['start'], 6) for n in notes)
        latest = -math.inf
        for n, answer in zip(notes, notes[1:]):
            start, release = n['start'], n['start'] + n['duration']
            available = start - latest >= .5 - 1e-6
            latest = max(latest, release)
            i = round(start / bar)
            if (not available or abs(start - i*bar) > 1e-6 or not 0 < i < min(count, len(mapping))
                    or any(lock['first'] <= i+1 and lock['last'] >= i for lock in locks)):
                continue
            prior, actual = mapping[i-1], mapping[i]
            if (type(prior) is not int or type(actual) is not int or prior < 1 or actual != prior + 1
                    or n['id'] in connected or any(n.get(k) for k in (
                        'sourceTuplet', 'slurTo', 'tieTo', 'graceBefore', 'arpeggio', 'ornament',
                        'sourceRef', 'retainedLeadEvent'))
                    or n.get('voice', '1') != answer.get('voice', '1')
                    or n.get('staff', 1) != answer.get('staff', 1)
                    or onsets[round(answer['start'], 6)] != 1
                    or any(event.get('vocalDelivery') == 'spoken' or event['midi'] is None
                           or event['velocity'] <= 0 for event in (n, answer))
                    or not 55 <= n['midi'] <= 88 or n['duration'] < .5
                    or not release - 1e-6 <= answer['start'] <= start + 2):
                continue
            # Another line already accounts for that sound before the beat.
            if any(other != part['id'] and begin < start and end > start - .5
                   for other, begin, end in sounding[n['midi']]):
                continue
            key = (part['id'], n['midi'], answer['midi'], round(answer['start']-start, 4))
            yield key, dict(partId=part['id'], noteId=n['id'], bar=i+1, sourceBar=actual,
                            proposedStart=start-.5, release=release)


def _early(track, at, beat, pitch):
    """Require a quiet approach, then a sustained near-pitch line through the beat."""
    sr = track.samplerate
    step = np.arange(-26, 9) / 32
    half = round(.033 * sr)
    indices = np.rint((at + step * beat) * sr).astype(int) - half
    if indices[0] < 0 or indices[-1] + 2*half > track.frames:
        return None
    track.seek(indices[0])
    data = track.read(indices[-1] - indices[0] + 2*half, always_2d=True, dtype='float32')
    frames = data[(indices - indices[0])[:, None] + np.arange(2*half)]
    size = 1 << (4 * half - 1).bit_length()
    bins = np.fft.rfftfreq(size, 1/sr)
    hz = 440 * 2 ** ((pitch - 69) / 12)
    spectrum = np.abs(np.fft.rfft(frames * np.hanning(2*half)[None, :, None], n=size, axis=1)).mean(axis=2) / half

    def band(low, high):
        return spectrum[:, (bins >= low*hz) & (bins <= high*hz)].max(axis=1)

    # A scoop may briefly approach the pitch from below. Check for stronger
    # neighbours and a lower octave rather than trusting a lone harmonic.
    energy = band(.927, 1.046)
    rival = np.maximum.reduce([band(.465, .535), band(.70, .86), band(1.14, 1.32)])
    floor = np.median(energy[step < -.62])
    post = np.median(energy[step >= 0])
    if post < max(1.e-4, 3*floor):
        return None
    # The broad onset band alone also accepts the skirt of an adjacent
    # semitone. Allow a sliding attack but require the local peak to settle.
    neighbourhood = (bins >= .91*hz) & (bins <= 1.09*hz)
    peaks = bins[neighbourhood][spectrum[:, neighbourhood].argmax(axis=1)]
    landing = (step >= -.125) & (step <= .125)
    if np.median(np.abs(1200 * np.log2(peaks[landing] / hz))) > 45:
        return None
    active = energy > max(.22*post, 2.6*floor)
    present = active & (energy > 1.35*rival)
    # The downbeat is precisely where other instruments can mask the singer.
    # Require dominance on approach and continuity of energy after the beat.
    if present[(step >= -.34) & (step < 0)].mean() < .80 or not active[(step >= 0) & (step <= .125)].all():
        return None
    sustained = np.flatnonzero(np.convolve(present.astype(int), np.ones(4), 'valid') == 4)
    if not sustained.size or not -.625 <= step[sustained[0]] <= -.375:
        return None
    return float(at + step[sustained[0]]*beat)


def review_pickups(project: dict, job: Path) -> list[dict]:
    """Use the job's source clock, not the arranged downbeat or practice rate."""
    source = json.loads((job/'project.json').read_text(encoding='utf-8'))
    clock = source.get('originalAudio') or {}
    linked = (project.get('originalAudio') or {}).get('url')
    options = (project.get('arrangement') or {}).get('options') or {}
    tempo, offset = clock.get('tempo'), clock.get('offsetSeconds')
    if (not all(type(v) in (float, int) and math.isfinite(v) for v in (tempo, offset, project['tempo']))
            or not 50 <= tempo <= 190 or abs(project['tempo'] - tempo) > .01
            or project['timeSignature'] not in ([3, 4], [4, 4])
            or source.get('timeSignature', project['timeSignature']) != project['timeSignature']
            or options.get('transpose', 0) != 0
            or (linked and clock.get('url') and linked != clock['url'])
            or any(s['tool'].startswith('tempo-') for score in (project, source)
                   for p in score.get('parts', []) for s in p.get('symbols', []))):
        return []
    beat = 60 / tempo
    groups = defaultdict(list)
    for key, entry in _entries(project):
        if entry['sourceBar'] <= source.get('measures', math.inf):
            groups[key].append(entry)
    cues = []
    with sf.SoundFile(job/'original.wav') as mix, sf.SoundFile(job/'stem-vocals.wav') as vocal:
        if (abs(len(mix)/mix.samplerate - len(vocal)/vocal.samplerate) > .03
                or any(not 8000 <= t.samplerate <= 96000 or t.channels > 2 for t in (mix, vocal))):
            return []
        for key, entries in groups.items():
            if len(entries) < 2:
                continue
            matches = []
            for cue in entries:
                at = offset + (cue['sourceBar']-1) * project['timeSignature'][0] * beat
                raw = _early(mix, at, beat, key[1])
                if raw is None:
                    continue
                stem = _early(vocal, at, beat, key[1])
                if stem is not None and abs(raw-stem) <= .095*beat:
                    matches.append(dict(cue, originalSeconds=round(raw, 5), vocalSeconds=round(stem, 5),
                                        downbeatSeconds=round(at, 5)))
            if len({cue['sourceBar'] for cue in matches}) >= 2:
                cues.extend(matches)
    return sorted(cues, key=lambda c: (c['bar'], c['partId']))


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from server.analysis_lock import hold

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path)
    parser.add_argument('--job', type=Path, required=True)
    args = parser.parse_args()
    try:
        with hold():
            result = review_pickups(json.loads(args.project.read_text(encoding='utf-8')), args.job)
    except (OSError, sf.LibsndfileError, ValueError, KeyError, TypeError) as exc:
        parser.error(f"无法核对工程或对应的原声与混合人声文件。{exc}")
    print(json.dumps(result, ensure_ascii=False, indent=2))
