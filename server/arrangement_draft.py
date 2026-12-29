"""Transcribe the musical roles needed to make a recording-based arrangement."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import soundfile as sf

from .accompaniment_bass import VERSION as LOW_VOICE, write_low_voice
from .audio_quality import run_quality_models
from .backing_harmony import finish_phrases, transcribe_backing_line
from .choir_colours import bind as bind_colours
from .comping import comping_cues
from .game import transcribe_lead
from .lead_event_anchors import attach_lead_event_anchors
from .lead_phrase_review import attach_lead_phrase_review
from .local_words import attach as attach_sung_words
from .rhythm import fit_beat_grid
from .rhythm_section import describe_section, resolve_section, set_draft_levels
from .score_rhythm import VERSION as RHYTHM_VERSION, infer_part_rhythm
from .stem_harmony import resolve_accompaniment
from .storage import JobStatus, atomic_json, read_json
from .vocal_focus import resolve_foreground
from .vocal_pair_review import attach as attach_vocal_pair_review
from .vocal_plateau import recover_repeated_attacks
from .vocal_recovery import refine_attacks
from .release_turns import attach_release_turns

VERSION = 'recording-arrangement-draft-1'


def _rhythm_parts(events: list[dict], grid: dict, duration: float, job_id: str) -> tuple[list[dict], dict]:
    parts, audits = [], {}
    extra = [e for e in events if not e['isDrum'] and e.get('evidenceOrigins') == [LOW_VOICE]]
    for kind, percussion, program, role, label, short_name, instrument, color in (
        ('bass', False, 33, 'bass', '低音 · 分轨候选', 'Bass', 'Demucs / periodic bass', '#5e8170'),
        ('drums', True, 0, 'percussion', '打击乐 · 起音候选', 'Perc', 'Demucs / acoustic drum attacks', '#81708a'),
    ):
        rows = [[e['start'], e['end'], e['midi'], e['velocity']]
                for e in events if e['isDrum'] == percussion and e.get('evidenceOrigins') != [LOW_VOICE]]
        if not rows:
            continue
        notes, audit = infer_part_rhythm(rows, grid, duration, kind, percussion=percussion,
                                         program=program, single_line=not percussion)
        if extra and not percussion and notes:
            write_low_voice(extra, grid, duration, notes, audit)
        audits[kind] = audit
        if notes:
            parts.append(dict(id=kind, sourceId=kind, name=label, shortName=short_name,
                              instrument=instrument, role=role, roleSource='model',
                              clef='percussion' if percussion else 'bass', program=program,
                              color=color, notes=notes, muted=False, solo=False, volume=.8, pan=0,
                              stemUrl=f'/api/audio/{job_id}/stem-{kind}.wav'))
    return parts, audits


def transcribe_arrangement_draft(directory: Path, project: dict, request: dict, status: JobStatus,
                                duration: float, mix_rms: float) -> tuple[dict, dict]:
    from .pipeline import separate_sources

    stems = separate_sources(directory/'analysis.wav', directory, status)
    if 'vocals' not in stems:
        raise ValueError('分轨未返回人声，无法生成编配底稿。')
    vocals, _ = sf.read(stems['vocals'], dtype='float32', always_2d=True)
    if not len(vocals) or float(np.sqrt(np.mean(vocals ** 2))) < .014 * max(mix_rms, 1e-8):
        raise ValueError('人声分轨电平过低，无法提取可用的主旋律。')
    del vocals
    status.check_cancelled()

    model_dir = run_quality_models(directory, {}, status)
    beat_evidence = read_json(model_dir/'models.json')
    with np.load(model_dir/'rhythm.npz', allow_pickle=False) as rhythm:
        grid = fit_beat_grid(rhythm['beats'], rhythm['downbeats'], project['tempo'], request.get('tempo'))
    # Preserve the pickup and the same origin across voice, harmony and rhythm parts.
    if grid['offsetSeconds'] > 0:
        grid['offsetSeconds'] = round(grid['offsetSeconds'] - 240 / grid['bpm'], 6)

    status.update(94, 'harmony', '正在从分轨提取低音、清晰鼓点与和弦变化。')
    events, section = resolve_section([], directory, grid, duration, status.check_cancelled, from_stems=True)
    events, chords, harmony = resolve_accompaniment(directory, events, grid, duration, status.check_cancelled)
    parts, rhythm_audits = _rhythm_parts(events, grid, duration, request['id'])

    project['tempo'] = project['originalAudio']['tempo'] = grid['bpm']
    project['originalAudio']['offsetSeconds'] = grid['offsetSeconds']
    end_beat = max((n['start'] + n['duration'] for part in parts for n in part['notes']), default=0.)
    project['measures'] = max(1, math.ceil(max(end_beat, (duration-grid['offsetSeconds'])*grid['bpm']/60)/4))
    project.update(parts=parts, chords=chords)
    source = project['source']
    quality = {'stage': 'recording_arrangement_draft', 'arrangementDraftVersion': VERSION,
               'scoreQuantizerVersion': RHYTHM_VERSION, 'groundTruthAvailable': False}
    transforms = ['保留 Beat This! 拍点和强拍记录。当前谱面按一组恒定速度和 4/4 网格映射。']
    source['warnings'].append('当前以恒定速度和 4/4 记谱。遇到变速、复合拍或变拍，请对照录音听校。')
    source['analysis'] = {'rhythm': grid, 'quality': quality, 'transforms': transforms}
    if not grid['confidence']:
        source['warnings'].append('学习模型的拍点不足，底稿采用备用速度和临时首拍。请对照原录音。')
    elif grid['downbeatCoherence'] < .45:
        source['warnings'].append('拍点已有估计，强拍位置证据偏弱。小节线和弱起需听校。')
    if chords:
        quality.update(accompanimentHarmonyVersion=harmony['version'], harmonyCoverage=harmony['coverage'])
        transforms.append('按伴奏分轨和低音时钟估计和弦换点，保留证据不足的空白。')
    else:
        source['warnings'].append('伴奏和弦证据不足，底稿将这层留空。')
    describe_section(project, section, from_stems=True)
    bind_colours(project, harmony.pop('colours', None), harmony.get('strumAttacks'),
                 harmony.get('keyboardGestures'))
    cues = comping_cues(harmony, parts, rhythm_audits, grid, chords)
    if cues:
        source['analysis']['comping'] = cues
        quality.update(compingVersion=cues['version'], compingBars=len(cues['bars']))
        transforms.append(f"有 {len(cues['bars'])} 小节里低音和伴奏短和弦同时起落，编配时可据此安排短句。")
    measured = rhythm_audits.get('bass', {}).get('lowVoiceNotes', 0)
    if measured:
        quality.update(accompanimentBassVersion=LOW_VOICE, accompanimentBassNotes=measured)
        transforms.append(f'低音分轨休止处，另从伴奏和弦中测得 {measured} 个低声部音符。单听低音分轨不含这些音。')
        for part in parts:
            if part['id'] == 'bass':
                part.update(name='低音 · 低音与伴奏分轨', instrument='Periodic bass + accompaniment low voice')

    receipt = {'version': VERSION, 'analyzedSeconds': duration, 'grid': grid, 'beatEvidence': beat_evidence,
               'rhythmSection': section, 'harmony': harmony, 'scoreTiming': rhythm_audits,
               'events': events, 'chords': chords, 'claimsMusicalCorrectness': False}
    atomic_json(directory/'quality-evidence.json', {'schemaVersion': 1, 'grid': grid,
                                                    'arrangementDraft': receipt})
    project = transcribe_lead(directory, project, request, status)
    lead_notes = next((p['notes'] for p in project['parts'] if p['id'] == 'game-vocals'), [])
    if not any(n.get('midi') is not None and n.get('vocalDelivery') != 'spoken' for n in lead_notes):
        raise ValueError('GAME 未检出有明确音高的主旋律，已保留原始模型候选供核对。')

    project = transcribe_backing_line(directory, project, request, status)
    project = resolve_foreground(directory, project, request, status)
    project = finish_phrases(directory, project, status)
    analysis = project['source']['analysis']
    phrases = analysis.get('backingPhrases', {})
    cue_count = len(phrases.get('figures', []))
    analysis['quality']['instrumentalCueStatus'] = 'proposed' if cue_count else 'insufficient'
    if not cue_count:
        project['source']['warnings'].append('当前没有足够明确的独立器乐动机，编配可先依据可用的和声与节奏。')
    set_draft_levels(project)
    project = attach_lead_phrase_review(directory, project, status)
    project = attach_lead_event_anchors(directory, project, request.get('uploadSha256'))
    # Use the decoder's clock before binding either pair review or words to a pitch.
    corrections = []
    project = recover_repeated_attacks(directory, project, corrections)
    if corrections:
        receipt['repeatedAttackCorrections'] = corrections
    project = attach_vocal_pair_review(directory, project, request.get('uploadSha256'))
    project = attach_sung_words(directory, project, request, status)
    # Word recognition uses the original decoder clock. Only now is it safe
    # to separate two pitches of one syllable or reject a wordless echo.
    refinements = []
    project = refine_attacks(directory, project, refinements)
    project = attach_release_turns(directory, project)
    if refinements:
        receipt['leadAttackRefinements'] = refinements
    return project, receipt
