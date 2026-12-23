"""Source-backed bass and percussion decisions for the full multi-instrument route."""
from __future__ import annotations

from collections import Counter
import logging
import math
from pathlib import Path

import soundfile as sf

from .bass_line import track_bass
from .drum_hits import resolve_hits
from .storage import Cancelled

VERSION = 'stem-rhythm-1'


def _bass(e):
    return not e['isDrum'] and 32 <= e['program'] <= 39


def _verify_clock(path: Path, duration: float):
    if path.is_symlink() or abs(sf.info(path).duration - duration) > .10:
        raise ValueError('The separated recording does not cover the analysis window')


def resolve_section(events: list[dict], directory: Path, grid: dict, duration: float, check=lambda: None, *, from_stems=False):
    """Raw hypotheses survive in the source cache. Each part can fail separately."""
    result = events
    report = dict(version=VERSION, bass={'status': 'missing'}, drums={'status': 'missing'})
    path = directory/'stem-bass.wav'
    previous = [e for e in events if _bass(e)]
    # Do not flatten two separately identified instruments to a single voice.
    if path.is_file() and not any(e.get('sourceId') for e in previous):
        try:
            _verify_clock(path, duration)
            proposed, info = track_bass(path, 60 / grid['bpm'], check)
            if from_stems:
                info['proposedEvents'] = proposed
            length = sum(e['end'] - e['start'] for e in proposed)
            coverage = length / max(1, info.get('activeSeconds', 0))
            info.update(previous=len(previous), used=False, coverage=round(coverage, 3))
            # A few leaked piano notes in a quiet bass stem are not a bass line.
            if (len(proposed) >= 6 and coverage >= .53 and info['periodicShare'] >= .6
                    and info['referenceDb'] > -47 and length > 2
                    and (previous or (len(proposed) >= 12 and info['referenceDb'] > -36))):
                program = Counter(e['program'] for e in previous).most_common(1)
                number = program[0][0] if program else 33
                candidate = [dict(e, program=number, isDrum=False, sourceId='bass',
                                  evidenceOrigins=[info['version']]) for e in proposed]
                result = [e for e in result if not _bass(e)] + candidate
                info['used'] = True
            report['bass'] = info
        except Cancelled:
            raise
        except (OSError, ValueError, RuntimeError):
            logging.exception('Bass evidence unavailable')
            report['bass'] = {'status': 'unavailable'}

    hits = [e for e in events if e['isDrum']]
    path = directory/'stem-drums.wav'
    if (hits or from_stems) and path.is_file():
        try:
            _verify_clock(path, duration)
            resolved, info = (resolve_hits(hits, path, check, from_stem=True, grid=grid) if from_stems
                              else resolve_hits(hits, path, check))
            if info['status'] == 'measured' and resolved:
                result = [e for e in result if not e['isDrum']] + resolved
                info['used'] = True
            report['drums'] = info
        except Cancelled:
            raise
        except (OSError, ValueError, RuntimeError):
            logging.exception('Drum evidence unavailable')
            report['drums'] = {'status': 'unavailable'}
    return result, report


def describe_section(project, report, *, from_stems=False):
    analysis = project['source']['analysis']
    quality = analysis['quality']
    quality['rhythmSectionVersion'] = report['version']
    bass, drums = report['bass'], report['drums']
    if bass.get('used'):
        quality.update(bassLineVersion=bass['version'], bassPeriodicShare=bass['periodicShare'])
        analysis['transforms'].append('从低音分轨核对基频、休止和同音再起，保留一条低音候选。')
        for part in project['parts']:
            if part.get('sourceId') == 'bass' and part['role'] == 'bass':
                part.update(name='低音 · 分轨候选', instrument='Demucs / periodic bass')
    if drums.get('used'):
        quality.update(drumHitVersion=drums['version'], drumHitsWithheld=len(drums['withheld']),
                       drumHitsShortened=len(drums.get('shortened', [])),
                       drumHitsRecovered=len(drums.get('recovered', [])))
        if from_stems:
            quality['drumProposalVersion'] = drums['proposalVersion']
            analysis['transforms'].append('从鼓分轨的清晰瞬态提议鼓点，鼓件和力度为估计。')
        else:
            analysis['transforms'].append('逐击核对鼓分轨的起音和强弱，竞争音色与未采用的落点另存。')
    for role, name in ((bass, '低音'), (drums, '打击乐')):
        if from_stems and not role.get('used'):
            project['source']['warnings'].append(f'{name}分轨证据不足或处理未完成，底稿未写入该声部。')
        elif role['status'] == 'unavailable':
            project['source']['warnings'].append(f'{name}分轨核对未完成，沿用多乐器识别候选。')


def _active_polyphony(notes):
    # Use sounding time, not the length of the file. Silence before an entrance
    # must not make a chord louder. Count held notes across barlines once.
    end = span = total = 0.
    for n in sorted(notes, key=lambda n: n['start']):
        if n.get('midi') is None:
            continue
        stop = n['start'] + n['duration']
        total += n['duration']
        span += max(0., stop - max(end, n['start']))
        end = max(stop, end)
    return max(1., total / span) if span else 1.


def set_draft_levels(project):
    """Initialize normal mixer faders only on new vocal-band transcriptions.

    At 120 BPM, .7 velocity and .8 fader, the offline sampler measured -37.7
    LUFS for single choir quarters vs -28.9 for kick/hat/snare eighths. Allow
    additional headroom for layered kit hits and simultaneous chord tones.
    This is a monitoring balance, not a loudness change in the sampler.
    """
    analysis = project.get('source', {}).get('analysis', {})
    quality = analysis.get('quality', {})
    if quality.get('rhythmSectionVersion') != VERSION or quality.get('draftMixVersion'):
        return
    if not any(p['role'] == 'lead' and p['notes'] for p in project['parts']):
        return
    faders = {'lead': .95, 'harmony': .58, 'bass': .61, 'percussion': .15}
    for part in project['parts']:
        if part['role'] in faders:
            part['volume'] = faders[part['role']]
        elif part['role'] == 'instrument':
            # Brass and winds are 3–6 dB hotter than a single choir note.
            base = .31 if 56 <= part.get('program', 0) < 80 else .44
            density = min(6, _active_polyphony(part['notes']))
            part['volume'] = round(base/math.sqrt(density), 2)
    quality['draftMixVersion'] = 'vocal-band-1'
    analysis['transforms'].append('按主唱、鼓组和伴奏同时发声的音数设置初始音量，可在声部混音里调整。')
