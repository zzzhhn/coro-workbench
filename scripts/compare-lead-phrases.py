#!/usr/bin/env python3
"""Private, offline A/B evidence adjudication for frozen lead-phrase windows.

For every window of a protocol freeze this compares two saved lead lines of the
same job (A: formal score, B: saved candidate) by absolute pitch, rests and
onsets on the score beat line, then measures each place where they differ at
the same time in the saved audio: harmonic lines in the original mix, the mixed
vocal stem and the separated lead/backing branches, and the two saved FCPE
contours. Octave disputes reuse ``server.vocal_octave._measure`` unchanged, so
they can only ever come out as "upper octave" or "ambiguous".

It never runs a model, never edits or replaces a score and never splices the
two lines. Identical windows keep A. B is marked "for listening only" when at
least one differing region has agreeing independent measurements for B and no
region has them for A; unknown or mixed evidence keeps A. Note counts and
majority votes are not used. "Supported" describes agreement between saved
measurements, not ground truth: a listener still decides.

Output is a private diagnostic. It must live outside the freeze directory so
it can never be served beside a blind listening page.

    .venv/bin/python scripts/compare-lead-phrases.py --freeze /path/FREEZE.json \
        --expected-freeze-sha <sha> --jobs /path/data --output /path/work/private-dir
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

VERSION = 'lead-phrase-ab-evidence-2'
PART_ID = 'game-vocals'
# Heuristics, not validated limits. The numbers were set before the first real
# run. One rule was added after it, in the conservative direction: a rest is
# only "supported" where the mixed vocal stem itself is quiet.
LIMITS = {
    'frameSeconds': .08, 'hopSeconds': .02, 'minimumRegionSeconds': .16, 'minimumFrames': 4,
    'lineDb': 7., 'tuningSemitones': .5, 'rivalSemitones': 2.5, 'presentFraction': .5, 'absentFraction': .2,
    'gateFractionOfReference': .1, 'gateAbsoluteRms': 1e-4,
    'voicedActivation': .5, 'minimumVoicedFrames': 8, 'minimumVoicedFraction': .35,
    'contourToleranceSemitones': .6, 'contourYesFraction': .6, 'contourNoFraction': .2, 'unvoicedFraction': .2,
    'branchQuietDb': -20., 'onsetDipSupported': .5, 'onsetDipAbsent': .7, 'weakBoundaryRatio': .5,
    'boundaryCalibrationNotes': 20,
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding='utf-8'))


def lead_notes(project: dict) -> list[dict]:
    part = next((p for p in project.get('parts', []) if p.get('id') == PART_ID), None)
    if part is None:
        part = next((p for p in project.get('parts', []) if p.get('role') == 'lead'), None)
    if part is None:
        raise ValueError('project has no lead part')
    return sorted((n for n in part['notes'] if n.get('midi') is not None), key=lambda n: (n['start'], n['midi']))


def _state(notes: list[dict], beat: float):
    """(midi, onset beat) of the note sounding at ``beat``; the later onset wins an overlap."""
    sounding = [n for n in notes if n['start'] - 1e-9 <= beat < n['start'] + n['duration'] - 1e-9]
    return (int(sounding[-1]['midi']), float(sounding[-1]['start']), sounding[-1].get('id')) if sounding else None


def differing_regions(a_notes: list[dict], b_notes: list[dict], start: float, end: float) -> list[dict]:
    """Maximal beat spans inside the window where the two lines are not the same."""
    cuts = {float(start), float(end)}
    for note in [*a_notes, *b_notes]:
        for beat in (note['start'], note['start'] + note['duration']):
            if start < beat < end:
                cuts.add(float(beat))
    cuts = sorted(cuts)
    regions: list[dict] = []
    previous = None
    for left, right in zip(cuts, cuts[1:]):
        a, b = _state(a_notes, (left + right) / 2), _state(b_notes, (left + right) / 2)
        pa, pb = (a[0] if a else None), (b[0] if b else None)
        if pa == pb:
            # Same pitch (or both resting): only a new attack in exactly one line differs.
            fresh_a, fresh_b = bool(a and abs(a[1] - left) < 1e-9), bool(b and abs(b[1] - left) < 1e-9)
            if pa is not None and fresh_a != fresh_b and previous == (pa, pb) and left > start:
                # A point event: it has no beat length of its own.
                regions.append({'kind': 'reattack', 'startBeat': left, 'endBeat': left, 'a': pa, 'b': pb,
                                'attackIn': 'A' if fresh_a else 'B', 'attackNoteId': (a if fresh_a else b)[2]})
            previous = (pa, pb)
            continue
        kind = ('a-only' if pb is None else 'b-only' if pa is None
                else 'octave' if (pa - pb) % 12 == 0 else 'pitch')
        last = regions[-1] if regions else None
        if last and last['kind'] == kind and (last['a'], last['b']) == (pa, pb) and abs(last['endBeat'] - left) < 1e-9:
            last['endBeat'] = right
        else:
            regions.append({'kind': kind, 'startBeat': left, 'endBeat': right, 'a': pa, 'b': pb})
        previous = (pa, pb)
    return regions


class Audio:
    """One window of one saved signal: frame spectra for harmonic-line checks."""

    def __init__(self, path: Path, start: float, end: float):
        import soundfile as sf
        frame, hop = LIMITS['frameSeconds'], LIMITS['hopSeconds']
        with sf.SoundFile(path) as audio:
            self.rate = audio.samplerate
            first = max(0, round((start - frame) * self.rate))
            audio.seek(min(first, audio.frames))
            mono = audio.read(max(0, round((end + frame) * self.rate) - first), dtype='float32', always_2d=True).mean(axis=1)
        self.origin = first / self.rate
        self.mono = mono
        length, step = round(self.rate * frame), round(self.rate * hop)
        count = max(0, 1 + (len(mono) - length) // step)
        size = 1 << (4 * length - 1).bit_length()
        self.bins = np.fft.rfftfreq(size, d=1 / self.rate)
        window = np.hanning(length) * (2 / length)
        frames = np.stack([mono[i * step:i * step + length] for i in range(count)]) if count else np.zeros((0, length))
        self.centers = self.origin + (np.arange(count) * step + length / 2) / self.rate
        self.rms = np.sqrt(np.mean(frames * frames, axis=1)) if count else np.zeros(0)
        self.amplitude = np.abs(np.fft.rfft(frames * window, n=size, axis=1)) if count else np.zeros((0, len(self.bins)))
        inside = (self.centers >= start) & (self.centers < end)
        self.reference = float(np.quantile(self.rms[inside], .8)) if inside.any() else 0.

    def _line(self, index: int, midi: float):
        """(harmonic-sum salience, clear fundamental plus one more partial) near ``midi``."""
        nominal = 440 * 2 ** ((midi - 69) / 12)
        if 4 * nominal * 1.03 + 47 >= self.rate / 2:
            return 0., False
        tuning = np.linspace(-LIMITS['tuningSemitones'], LIMITS['tuningSemitones'], 11)
        hz = nominal * 2 ** (tuning[:, None] / 12) * np.arange(1, 5)
        spectrum = self.amplitude[index]
        grid = np.interp(hz, self.bins, spectrum)
        best = int(np.argmax(np.sqrt(grid).sum(axis=1)))
        offset = min(nominal * .22, 47.)
        shoulder = np.maximum(np.interp(hz[best] - offset, self.bins, spectrum), np.interp(hz[best] + offset, self.bins, spectrum))
        clear = 20 * np.log10(np.maximum(grid[best], 1e-9) / np.maximum(shoulder, 1e-9)) >= LIMITS['lineDb']
        return float(np.sqrt(grid[best]).sum()), bool(clear[0] and (clear[1] or clear[2]))

    def presence(self, start: float, end: float, midi: int, rival: int | None, reference: float) -> dict:
        """Share of the span's frames that carry ``midi`` as an audible harmonic line."""
        indices = np.flatnonzero((self.centers >= start + LIMITS['hopSeconds']) & (self.centers <= end - LIMITS['hopSeconds']))
        if len(indices) < LIMITS['minimumFrames']:
            return {'state': 'unknown', 'frames': int(len(indices))}
        gate = max(LIMITS['gateAbsoluteRms'], LIMITS['gateFractionOfReference'] * reference)
        close = rival is not None and abs(rival - midi) <= LIMITS['rivalSemitones']
        present = 0
        for index in indices:
            if self.rms[index] < gate:
                continue
            salience, clear = self._line(index, midi)
            # Neighbouring semitones share one spectral lobe: the stronger comb wins the frame.
            if clear and (not close or salience >= self._line(index, rival)[0]):
                present += 1
        fraction = present / len(indices)
        state = ('yes' if fraction >= LIMITS['presentFraction'] else 'no' if fraction <= LIMITS['absentFraction'] else 'unknown')
        return {'state': state, 'fraction': round(fraction, 3), 'frames': int(len(indices))}

    def level_db(self, start: float, end: float, reference: float) -> float | None:
        inside = self.rms[(self.centers >= start) & (self.centers < end)]
        if not len(inside) or reference <= 0:
            return None
        return round(20 * math.log10(max(float(np.sqrt(np.mean(inside * inside))), 1e-9) / reference), 1)


def load_contour(path: Path) -> dict | None:
    try:
        with np.load(path, allow_pickle=False) as stored:
            time, f0, activation = (np.asarray(stored[k], dtype=float) for k in ('time', 'f0', 'activation'))
    except Exception:  # noqa: BLE001 - a missing contour only removes its measurements
        return None
    voiced = np.isfinite(f0) & (f0 > 0) & (activation >= LIMITS['voicedActivation'])
    midi = np.full(time.shape, np.nan)
    midi[voiced] = 69 + 12 * np.log2(f0[voiced] / 440)
    return {'time': time, 'midi': midi, 'voiced': voiced}


def contour_state(contour: dict | None, start: float, end: float, midi: int) -> dict:
    """Does this FCPE contour sit on ``midi`` (absolute pitch) over the span?"""
    if contour is None:
        return {'state': 'unknown', 'reason': 'no contour'}
    left, right = np.searchsorted(contour['time'], [start, end], side='left')
    frames = int(right - left)
    if frames < LIMITS['minimumVoicedFrames']:
        return {'state': 'unknown', 'frames': frames}
    pitched = contour['midi'][left:right][contour['voiced'][left:right]]
    voiced = len(pitched) / frames
    result = {'voicedFraction': round(voiced, 3), 'frames': frames}
    if voiced < LIMITS['unvoicedFraction']:
        return {**result, 'state': 'unvoiced'}
    if len(pitched) < LIMITS['minimumVoicedFrames'] or voiced < LIMITS['minimumVoicedFraction']:
        return {**result, 'state': 'unknown'}
    fraction = float(np.mean(np.abs(pitched - midi) <= LIMITS['contourToleranceSemitones']))
    state = ('yes' if fraction >= LIMITS['contourYesFraction'] else 'no' if fraction <= LIMITS['contourNoFraction'] else 'unknown')
    return {**result, 'state': state, 'fraction': round(fraction, 3), 'medianMidi': round(float(np.median(pitched)), 2)}


class Evidence:
    """Everything measured at one window; each source is optional."""

    def __init__(self, job: Path, candidate: Path, start: float, end: float):
        self.job, self.start, self.end = job, start, end
        self.signals = {}
        for name, file in (('mix', 'original.wav'), ('vocals', 'stem-vocals.wav'), ('lead', 'stem-lead.wav'), ('backing', 'stem-backing.wav')):
            path = job / file
            if path.is_file():
                self.signals[name] = Audio(path, start, end)
        self.contours = {'A': load_contour(job / 'multi-source-models/vocals-fcpe.npz'),
                         'B': load_contour(candidate / 'fcpe/vocals-fcpe.npz')}
        self.vocal_reference = self.signals['vocals'].reference if 'vocals' in self.signals else 0.

    def comb(self, name: str, start: float, end: float, midi: int, rival: int | None = None) -> dict:
        signal = self.signals.get(name)
        if signal is None:
            return {'state': 'unknown', 'reason': 'no audio'}
        reference = signal.reference if name == 'mix' else self.vocal_reference
        return signal.presence(start, end, midi, rival, reference)

    def claim(self, start: float, end: float, midi: int, rival: int | None = None) -> dict:
        return {'midi': midi,
                **{f'comb{name.capitalize()}': self.comb(name, start, end, midi, rival) for name in ('mix', 'vocals', 'lead', 'backing')},
                'contourA': contour_state(self.contours['A'], start, end, midi),
                'contourB': contour_state(self.contours['B'], start, end, midi)}

    def levels(self, start: float, end: float) -> dict:
        return {name: self.signals[name].level_db(start, end, self.vocal_reference)
                for name in ('vocals', 'lead', 'backing') if name in self.signals}

    def octave(self, start: float, end: float, low_midi: int) -> dict:
        """The repository's own octave adjudicator: 'upper_octave' or an abstention."""
        import soundfile as sf
        from server.vocal_octave import VERSION as OCTAVE_VERSION, _measure
        results = {'method': OCTAVE_VERSION}
        for name in ('vocals', 'lead'):
            vocal, mixture = self.job / f'stem-{name}.wav', self.job / 'original.wav'
            if not vocal.is_file() or not mixture.is_file():
                results[name] = {'decision': 'no audio'}
                continue
            with sf.SoundFile(vocal) as voice, sf.SoundFile(mixture) as mix:
                if (voice.samplerate, voice.channels) != (mix.samplerate, mix.channels) or abs(voice.frames - mix.frames) > 1:
                    results[name] = {'decision': 'waveforms_not_on_same_sample_grid'}
                else:
                    results[name] = _measure(voice, mix, start, end, low_midi)
        return results


def _is(measure: dict, *states: str) -> bool:
    return measure.get('state') in states


def _quiet(levels: dict) -> bool:
    """A rest needs a quiet mixed vocal stem, independent of the KARA2 branches."""
    level = levels.get('vocals')
    return level is not None and level <= LIMITS['branchQuietDb']


def _branch_note(a: dict | None, b: dict | None, levels: dict) -> str | None:
    """Voice-identity context only; KARA2 branches are hypotheses and decide nothing."""
    for arm,claim in [('A',a),('B',b)]:
        if claim and _is(claim['combBacking'], 'yes') and not _is(claim['combLead'], 'yes'):
            return f'{arm} 的音高在 KARA2 伴唱分支里找到，主唱分支证据不足；谁是主唱无法由此判定。'
    lead, backing = levels.get('lead'), levels.get('backing')
    if lead is not None and backing is not None and lead <= LIMITS['branchQuietDb'] and backing > lead + 10:
        return f'这一段 KARA2 主唱分支很弱（{lead} dB），人声几乎都在伴唱分支（{backing} dB）；谁是主唱无法由此判定。'
    return None


def judge_region(region: dict, evidence: Evidence, seconds) -> dict:
    """Verdict for one differing region: 'A-supported', 'B-supported' or 'unknown'."""
    start, end = seconds(region['startBeat']), seconds(region['endBeat'])
    result = {**region, 'startSeconds': round(start, 3), 'endSeconds': round(end, 3), 'verdict': 'unknown', 'basis': []}
    if region['kind'] == 'reattack':
        result['basis'].append('只差一次起音；起音线索不参与整句裁决，见 onsetHint。')
        return result
    if end - start < LIMITS['minimumRegionSeconds']:
        result['basis'].append('区间太短，无法可靠测量。')
        return result
    pa, pb = region['a'], region['b']
    a = evidence.claim(start, end, pa, pb) if pa is not None else None
    b = evidence.claim(start, end, pb, pa) if pb is not None else None
    levels = evidence.levels(start, end)
    result['measurements'] = {'A': a, 'B': b, 'levelsDb': levels}
    context = _branch_note(a, b, levels)
    if context:
        result['identityContext'] = context
    if region['kind'] == 'octave':
        upper, low = ('A', pb) if pa > pb else ('B', pa)
        octave = evidence.octave(start, end, low)
        result['measurements']['octave'] = octave
        claim = a if upper == 'A' else b
        contour_high = _is(claim['contourA'], 'yes') or _is(claim['contourB'], 'yes')
        if octave['vocals'].get('decision') == 'upper_octave' and contour_high:
            result['verdict'] = f'{upper}-supported'
            result['basis'] += ['人声 stem 与原混音的谐波梳判为上八度（vocal_octave._measure）。', 'FCPE 轮廓也落在上八度。']
        else:
            result['basis'].append(f"八度裁决为 {octave['vocals'].get('decision')}，或 FCPE 未落在上八度；下八度一方无法被这个工具证实。")
    elif region['kind'] == 'pitch':
        for arm, own, other, cross in (('A', a, b, 'contourB'), ('B', b, a, 'contourA')):
            if (_is(own[cross], 'yes') and not _is(other[cross], 'yes') and _is(own['combVocals'], 'yes')
                    and _is(own['combMix'], 'yes') and not _is(other['combVocals'], 'yes')):
                result['verdict'] = f'{arm}-supported'
                result['basis'] += [f"对方输入上的 FCPE 轮廓落在 {arm} 的音高。", f"人声 stem 与原混音都有 {arm} 音高的谐波线，另一方的音高在人声 stem 里不成立。"]
        if result['verdict'] == 'unknown':
            both = _is(a['combVocals'], 'yes') and _is(b['combVocals'], 'yes')
            result['basis'].append('两个音高在人声 stem 里都成立，可能是两个声部。' if both else '没有足够的交叉证据支持任何一方。')
    elif region['kind'] == 'a-only':
        if (_is(a['combVocals'], 'yes') and _is(a['combMix'], 'yes') and _is(a['contourA'], 'yes')
                and (_is(a['contourB'], 'yes') or _is(a['combLead'], 'yes'))):
            result['verdict'] = 'A-supported'
            result['basis'].append('A 的音高在人声 stem、原混音和 FCPE 里都成立，在 B 自己的输入（主唱分支）里也能找到；这个音确实被唱出，是否属于主唱不由此判定。')
        elif (_is(a['combVocals'], 'no') and _is(a['combMix'], 'no') and _is(a['contourA'], 'no', 'unvoiced')
              and _is(a['contourB'], 'no', 'unvoiced')):
            if _quiet(levels):
                result['verdict'] = 'B-supported'
                result['basis'].append('A 的音在人声 stem、原混音和两条 FCPE 轮廓里都找不到，人声 stem 在这里也安静；B 的休止有依据。')
            else:
                result['basis'].append(f"A 的音高找不到，但人声 stem 在这里并不安静（{levels.get('vocals')} dB），不能说 B 的休止成立。")
        else:
            result['basis'].append('B 在这里休止；A 的音是否属于主唱没有足够的交叉证据。')
    elif region['kind'] == 'b-only':
        if _is(b['combVocals'], 'yes') and _is(b['combMix'], 'yes') and _is(b['contourB'], 'yes') and _is(b['contourA'], 'yes'):
            result['verdict'] = 'B-supported'
            result['basis'].append('B 的音在人声 stem、原混音和两条 FCPE 轮廓里都成立；A 漏了它。')
        elif (_is(b['combLead'], 'no') and _is(b['combVocals'], 'no') and _is(b['combMix'], 'no')
              and _is(b['contourB'], 'no', 'unvoiced')):
            if _quiet(levels):
                result['verdict'] = 'A-supported'
                result['basis'].append('B 的音在主唱分支、人声 stem、原混音和 FCPE 里都找不到，人声 stem 在这里也安静；A 的休止有依据。')
            else:
                result['basis'].append(f"B 的音高找不到，但人声 stem 在这里并不安静（{levels.get('vocals')} dB），不能说 A 的休止成立。")
        else:
            result['basis'].append('A 在这里休止；B 的音没有足够的交叉证据。')
    # Pitch existence and foreground identity are different claims. A tracker
    # hearing the rival's backing hook is not independent ownership evidence.
    selected = {'A-supported': a, 'B-supported': b}.get(result['verdict'])
    if selected is not None and not _is(selected['combLead'], 'yes'):
        result['pitchEvidenceVerdict'] = result['verdict']
        result['identityVeto'] = True
        result['verdict'] = 'unknown'
        result['basis'].append('能测到这个音，不等于它属于主唱；分离主唱分支没有充分的独立音高支持。保留未分配，不据此判对方是休止。')
    return result


def onset_hints(regions: list[dict], job: Path, timing: dict, a_timing: list[dict], seconds) -> None:
    """Annotate reattack regions. A hint only: boundary plus energy dip is not a validated detector."""
    disputed = [r for r in regions if r['kind'] == 'reattack']
    if not disputed:
        return
    import soundfile as sf
    try:
        with np.load(job / 'game/syllable-boundary.npz', allow_pickle=False) as stored:
            order = np.argsort(stored['time'], kind='stable')
            edge_time, edge = stored['time'][order], stored['edge'][order]
        with sf.SoundFile(job / 'stem-vocals.wav') as audio:
            rate = audio.samplerate
            low = max(0., min(seconds(r['startBeat']) for r in disputed) - 1.)
            audio.seek(round(low * rate))
            high = max(seconds(r['endBeat']) for r in disputed) + 1.
            mono = audio.read(round((high - low) * rate), dtype='float32', always_2d=True).mean(axis=1)
    except Exception:  # noqa: BLE001
        for region in disputed:
            region['onsetHint'] = {'state': 'unknown', 'reason': 'no boundary evidence or vocal stem'}
        return
    size = round(rate * .01)
    envelope = np.sqrt(np.mean(mono[:len(mono) // size * size].reshape(-1, size) ** 2, axis=1))

    def peak(at):
        left, right = np.searchsorted(edge_time, [at - .05, at + .05])
        return float(edge[left:right].max()) if right > left else None
    peaks = [p for p in (peak(row['sourceStartSeconds']) for row in a_timing if 'sourceStartSeconds' in row) if p is not None]
    typical = float(np.median(peaks)) if len(peaks) >= LIMITS['boundaryCalibrationNotes'] else None
    for region in disputed:
        row = timing[region['attackIn']].get(region.get('attackNoteId')) or {}
        at = row.get('sourceStartSeconds', seconds(region['startBeat']))
        index = int(round((at - low) / .01))
        centre, before, after = envelope[max(0, index - 4):index + 4], envelope[max(0, index - 16):max(0, index - 4)], envelope[index + 4:index + 16]
        boundary = peak(at)
        if typical is None or boundary is None or not len(centre) or not len(before) or not len(after):
            region['onsetHint'] = {'state': 'unknown', 'reason': 'not enough boundary evidence'}
            continue
        reference = min(float(before.max()), float(after.max()))
        dip = float(centre.min()) / reference if reference > 1e-7 else None
        state = 'unknown'
        if dip is not None and boundary >= typical and dip <= LIMITS['onsetDipSupported']:
            state = 'attack-heard'
        elif dip is not None and boundary <= LIMITS['weakBoundaryRatio'] * typical and dip >= LIMITS['onsetDipAbsent']:
            state = 'no-attack-heard'
        region['onsetHint'] = {'state': state, 'attackIn': region['attackIn'], 'seconds': round(float(at), 3),
                               'boundary': round(boundary, 4), 'typicalBoundary': round(typical, 4),
                               'energyDip': None if dip is None else round(dip, 3),
                               'meaning': 'hint only; never used for the window decision'}


def judge_window(regions: list[dict]) -> dict:
    """Keep A unless measured regions favour B and none favours A. No counting, no voting."""
    for_a = [r for r in regions if r['verdict'] == 'A-supported']
    for_b = [r for r in regions if r['verdict'] == 'B-supported']
    if not regions:
        decision, status, reason = 'keep-A', 'identical', 'A 与 B 在这个窗口的音高、休止和起音完全相同。'
    elif any(r.get('identityVeto') for r in regions):
        decision, status, reason = 'withhold-endorsement', 'identity-unresolved', '这段有音符能听见，但缺乏主唱归属证据；不把 A 或 B 背书为主线，不改原始转写。'
    elif for_b and not for_a:
        decision, status = 'B-listen-only', 'B-supported'
        reason = '至少一处差异有多项独立测量支持 B，且没有任何一处支持 A；仅建议听审 B，不替换、不拼接。'
    elif for_b and for_a:
        decision, status, reason = 'keep-A', 'mixed-evidence', '有的差异支持 A，有的支持 B；整句不能拼接，保留 A。'
    elif for_a:
        decision, status, reason = 'keep-A', 'A-supported', '有测量支持 A，没有支持 B 的。'
    else:
        decision, status, reason = 'keep-A', 'unknown', '有差异，但没有足够的交叉证据支持任何一方；未知保留 A。'
    beats = {}
    for region in regions:
        if region['kind'] != 'reattack':
            beats[region['verdict']] = round(beats.get(region['verdict'], 0.) + region['endBeat'] - region['startBeat'], 4)
    return {'decision': decision, 'status': status, 'supported': decision == 'B-listen-only', 'reason': reason,
            'differingBeatsByVerdict': beats, 'attackOnlyDifferences': sum(r['kind'] == 'reattack' for r in regions),
            'replacesScore': False, 'splices': False}


def check_inputs(song: dict, job: Path, candidate: Path) -> dict:
    """Refuse to judge inputs that differ from the frozen A files or B's own receipt."""
    report = {'A': {}, 'B': {}}
    for name, expected in (song.get('baselineSha256') or {}).items():
        path = (job / name).resolve()
        report['A'][name] = path.is_relative_to(job.resolve()) and path.is_file() and sha256(path) == expected
    receipt = candidate / 'receipt.json'
    if receipt.is_file():
        outputs = read_json(receipt).get('outputs') or {}
        for name in ('project.json', 'fcpe/vocals-fcpe.npz', 'score-evidence.json'):
            if name in outputs:
                report['B'][name] = (candidate / name).is_file() and sha256(candidate / name) == outputs[name]
    bad = [f'{arm}:{name}' for arm in report for name, same in report[arm].items() if not same]
    if bad:
        raise ValueError(f'inputs differ from the freeze or receipt: {", ".join(bad)}')
    return report


def adjudicate(freeze_path: Path, jobs: Path, output: Path, expected_sha: str = '', candidates: Path | None = None) -> dict:
    freeze_path, output = freeze_path.resolve(), output.resolve()
    base = (candidates or freeze_path.parent).resolve()
    for public in {freeze_path.parent, base}:
        if output == public or public in output.parents:
            raise ValueError('output must be a private directory outside the freeze/listening directory')
    actual = sha256(freeze_path)
    if any((output / name).exists() for name in ('adjudication.json','ADJUDICATION.md')):
        raise ValueError('Private adjudication already exists; choose a new output directory')
    if expected_sha and actual != expected_sha:
        raise ValueError('freeze file does not match the expected sha256')
    freeze = read_json(freeze_path)
    windows = []
    for name, song in freeze['songs'].items():
        job, candidate = jobs / song['jobId'], base / name / 'B'
        if job.resolve().parent != jobs.resolve() or candidate.resolve().parent.parent != base:
            raise ValueError('Song or job is outside its experiment directory')
        verified = check_inputs(song, job, candidate)
        a_project, b_project = read_json(job / 'project.json'), read_json(candidate / 'project.json')
        audio = a_project.get('originalAudio') or {}
        offset = float(song.get('originalOffsetSeconds', audio.get('offsetSeconds', 0.)))
        spb = 60 / float(song.get('tempo', audio.get('tempo', a_project['tempo'])))
        seconds = lambda beat: offset + beat * spb  # noqa: E731 - the player's own beat-to-recording map
        a_notes, b_notes = lead_notes(a_project), lead_notes(b_project)
        timing = {}
        for arm, path in (('A', job / 'game/score-evidence.json'), ('B', candidate / 'score-evidence.json')):
            rows = read_json(path)['details']['timing'] if path.is_file() else []
            timing[arm] = {row['noteId']: row for row in rows}
        for window in song['windows']:
            start, end = float(window['startBeat']), float(window['endBeat'])
            evidence = Evidence(job, candidate, seconds(start), seconds(end))
            regions = [judge_region(r, evidence, seconds) for r in differing_regions(a_notes, b_notes, start, end)]
            onset_hints(regions, job, timing, list(timing['A'].values()), seconds)
            inside = lambda notes: sum(start <= n['start'] < end for n in notes)  # noqa: E731
            windows.append({'id': window['id'], 'song': name, 'kind': window.get('kind'), 'startBeat': start, 'endBeat': end,
                            'startSeconds': round(seconds(start), 3), 'endSeconds': round(seconds(end), 3),
                            'notesStartingInWindow': {'A': inside(a_notes), 'B': inside(b_notes)},
                            'availableEvidence': {**{k: True for k in evidence.signals}, 'contourA': evidence.contours['A'] is not None,
                                                  'contourB': evidence.contours['B'] is not None},
                            'inputsVerified': verified, **judge_window(regions), 'regions': regions})
            windows[-1]['sameBeats'] = round(end - start - sum(windows[-1]['differingBeatsByVerdict'].values()), 4)
    report = {'version': VERSION, 'private': True, 'freezeSha256': actual, 'protocol': freeze.get('protocol'),
              'claimsMusicalCorrectness': False, 'modelInference': False, 'referenceNotesUsed': False,
              'supportedMeaning': 'independent saved measurements agree; not ground truth and not a listening result',
              'limits': LIMITS, 'windows': windows}
    output.mkdir(parents=True, exist_ok=True)
    (output / 'adjudication.json').write_text(json.dumps(report, ensure_ascii=False, indent=1, allow_nan=False), encoding='utf-8')
    (output / 'ADJUDICATION.md').write_text(markdown(report), encoding='utf-8')
    return report


def markdown(report: dict) -> str:
    names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
    pitch = lambda midi: '休止' if midi is None else f'{names[midi % 12]}{midi // 12 - 1}'  # noqa: E731
    lines = ['# 主旋律 A/B 整句证据裁决（私有诊断，不进入盲评页）', '',
             '“supported” 只表示保存的独立测量互相一致，不是标准答案，也不是听审结果。未知一律保留 A；不替换、不拼接。', '',
             '| 窗口 | 类型 | 裁决 | 状态 | 相同拍数 | 差异拍数（按区间结论） | 仅起音不同 |', '|---|---|---|---|---|---|---|']
    for window in report['windows']:
        beats = '；'.join(f'{k} {v:g}' for k, v in window['differingBeatsByVerdict'].items()) or '无差异'
        lines.append(f"| {window['id']} | {window['kind']} | {window['decision']} | {window['status']} | "
                     f"{window['sameBeats']:g}/{window['endBeat'] - window['startBeat']:g} | {beats} | {window['attackOnlyDifferences']} |")
    for window in report['windows']:
        lines += ['', f"## {window['id']}：{window['decision']}（{window['status']}）", '', window['reason'], '']
        for region in window['regions']:
            if region['verdict'] == 'unknown' and region['kind'] == 'reattack':
                hint = region.get('onsetHint', {})
                lines.append(f"- 拍 {region['startBeat']:g}：{region['attackIn']} 多一次起音（{pitch(region['a'])}），线索 {hint.get('state', 'unknown')}，不参与裁决。")
                continue
            lines.append(f"- 拍 {region['startBeat']:g}–{region['endBeat']:g}（{region['startSeconds']}–{region['endSeconds']} 秒），"
                         f"{region['kind']}：A {pitch(region['a'])} / B {pitch(region['b'])} → {region['verdict']}。{''.join(region['basis'])}"
                         + (f" {region['identityContext']}" if region.get('identityContext') else ''))
    return '\n'.join(lines) + '\n'


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--freeze', type=Path, required=True, help='protocol FREEZE.json')
    parser.add_argument('--expected-freeze-sha', default='', help='sha256 the freeze file must have')
    parser.add_argument('--jobs', type=Path, required=True, help='directory holding the frozen job folders')
    parser.add_argument('--candidates', type=Path, help='directory holding <song>/B; defaults to the freeze directory')
    parser.add_argument('--output', type=Path, required=True, help='private output directory, outside the freeze directory')
    args = parser.parse_args(argv)
    try:
        report = adjudicate(args.freeze, args.jobs, args.output, args.expected_freeze_sha, args.candidates)
    except (ValueError, OSError, KeyError) as error:
        print(f'error: {error}', file=sys.stderr)
        return 2
    for window in report['windows']:
        print(f"{window['id']:14s} {window['decision']:14s} {window['status']:15s} same {window['sameBeats']:g} "
              f"differ {window['differingBeatsByVerdict']} attack-only {window['attackOnlyDifferences']}")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
