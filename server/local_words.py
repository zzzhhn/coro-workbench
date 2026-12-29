"""Optional local-only word recognition for the recording arrangement route.

The model never receives a score, title, lyric prompt or other recording. Only
time-bound suggestions travel with the draft. No singing decision reads text.
"""

from __future__ import annotations

from importlib.util import find_spec
import logging
import os
from pathlib import Path
import re
import subprocess
import sys

from . import config
from .game import run_helper
from .lead_event_anchors import _milliseconds
from .separator_stems import file_sha256
from .storage import Cancelled, atomic_json, read_json
from .sung_words import align_words

VERSION = 'sung-words-1'
FILES = {'analysis': 'analysis.wav', 'vocals': 'stem-vocals.wav', 'lead': 'stem-lead.wav'}
PART = 'game-vocals'


def local_model() -> Path | None:
    if os.environ.get('CORO_SUNG_WORDS', '').casefold() == 'off' or not find_spec('mlx_whisper'):
        return None
    custom = os.environ.get('CORO_WHISPER_DIR')
    hub = Path(
        os.environ.get('HF_HUB_CACHE')
        or Path(os.environ.get('HF_HOME') or Path.home() / '.cache/huggingface') / 'hub'
    )
    snapshots = hub / 'models--mlx-community--whisper-large-v3-turbo/snapshots'
    choices = [Path(custom).expanduser()] if custom else sorted(snapshots.glob('*'))
    return next(
        (
            d.resolve()
            for d in choices
            if (d / 'config.json').is_file() and (d / 'weights.safetensors').is_file()
        ),
        None,
    )


def _consensus(samples):
    """Only a clear winner across the song can overrule a misleading intro."""
    from collections import Counter

    votes = Counter()
    for row in samples:
        if not row:
            continue
        lang = max(row, key=row.get)
        if row[lang] >= 0.65:
            votes[lang] += 1
    if votes:
        choice, count = votes.most_common(1)[0]
        if count >= 3 and count > len(samples) / 2:
            return choice


def _vocal_language(wave, model):
    # Mixed-language songs may open with an instrumental, a sample, or
    # a short phrase in another language. Inspect four spaced vocal
    # windows without a text prompt. Keep native auto detection on a tie.
    if len(wave) < 90 * 16000:
        return None
    try:
        import mlx.core as mx
        from mlx_whisper.transcribe import (
            ModelHolder,
            log_mel_spectrogram,
            N_SAMPLES,
            N_FRAMES,
            pad_or_trim,
        )

        loaded = ModelHolder.get_model(str(model), mx.float16)
        if not loaded.is_multilingual:
            return None
        results = []
        for fraction in (0.10, 0.35, 0.60, 0.85):
            start = round((len(wave) - N_SAMPLES) * fraction)
            span = wave[start : start + N_SAMPLES]
            if abs(span).max() < 0.01:
                results.append({})
                continue
            mel = log_mel_spectrogram(span, n_mels=loaded.dims.n_mels, padding=N_SAMPLES)
            _, p = loaded.detect_language(pad_or_trim(mel, N_FRAMES, axis=-2).astype(mx.float16))
            results.append({k: float(v) for k, v in p.items()})
            mx.clear_cache()
        return _consensus(results)
    except (ImportError, AttributeError, TypeError, KeyError, ValueError, RuntimeError):
        logging.info('Language sampling unavailable, using per-stream detection', exc_info=True)
        return None


def _recognize(directory: Path, model: Path):
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')
    import mlx.core as mx
    import mlx_whisper
    import numpy as np

    mx.set_cache_limit(240 * 1024**2)
    streams = {}
    language = None
    for name in ('vocals', 'analysis', 'lead'):
        filename = FILES[name]
        wav = directory / filename
        if not wav.is_file() or wav.is_symlink():
            continue
        data = subprocess.check_output(
            [
                config.binary('ffmpeg'),
                '-nostdin',
                '-v',
                'error',
                '-threads',
                '1',
                '-i',
                str(wav),
                '-ac',
                '1',
                '-ar',
                '16000',
                '-f',
                'f32le',
                '-',
            ],
            timeout=90,
        )
        samples = np.frombuffer(data, '<f4').copy()
        if not len(samples) or not np.isfinite(samples).all() or abs(samples).max() < 0.001:
            continue
        samples *= 0.85 / abs(samples).max()
        if name == 'vocals':
            language = _vocal_language(samples, model)
        result = mlx_whisper.transcribe(
            samples,
            path_or_hf_repo=str(model),
            language=language,
            temperature=0.0,
            condition_on_previous_text=False,
            word_timestamps=True,
            verbose=None,
            hallucination_silence_threshold=1.6,
        )
        fields = ('start', 'end', 'words', 'avg_logprob', 'no_speech_prob', 'compression_ratio')
        streams[name] = dict(
            language=result.get('language'),
            sha256=file_sha256(wav),
            segments=[{k: v for k, v in seg.items() if k in fields} for seg in result['segments']],
        )
        mx.clear_cache()
    atomic_json(directory / 'game/sung-words.json', {'version': VERSION, 'streams': streams})


def _eligible(project, upload):
    analysis = project.get('source', {}).get('analysis') or {}
    anchors = analysis.get('leadEventAnchors') or {}
    game = analysis.get('game') or {}
    return (
        isinstance(upload, str)
        and re.fullmatch('[a-f0-9]{64}', upload)
        and project['source'].get('kind') == 'audio'
        and not project.get('arrangement')
        and anchors.get('version') == 'lead-event-anchors-1'
        and anchors.get('partId') == PART
        and anchors.get('uploadSha256') == upload
        and game.get('lyricsProvided') is False
        and game.get('inference', {}).get('referenceUsed') is False
        and any(
            p['id'] == PART
            and p['role'] == 'lead'
            and p['notes']
            and not any(n.get('lyric') for n in p['notes'])
            for p in project.get('parts', [])
        )
    )


def suggestions(project, upload, vocal_hash, timing, streams):
    if not _eligible(project, upload) or len(streams) < 2 or set(streams) - set(FILES):
        return []
    analysis = project['source']['analysis']
    if not vocal_hash or analysis['game']['inference'].get('sourceSha256') != vocal_hash:
        return []
    anchors = {a['noteId']: a for a in analysis['leadEventAnchors']['notes']}
    notes = next(p['notes'] for p in project['parts'] if p['id'] == PART)
    pitches = {n['id']: n['midi'] for n in notes if n.get('origin') == 'transcribed'}
    bound = []
    for r in timing:
        anchor = anchors.get(r['noteId'])
        if (
            anchor
            and r.get('fallback') is False
            and anchor['midi'] == pitches.get(r['noteId'])
            and anchor['startMs'] == _milliseconds(r['sourceStartSeconds'])
            and anchor['endMs'] == _milliseconds(r['sourceEndSeconds'])
        ):
            bound.append(r)
    return align_words(notes, bound, streams)


def with_suggestions(project, rows):
    if not rows:
        return project
    source = project['source']
    analysis = source['analysis']
    upload = analysis['leadEventAnchors']['uploadSha256']
    notes = {n['id']: n for p in project['parts'] if p['id'] == PART for n in p['notes']}
    words = [
        dict(
            noteId=r['noteId'],
            text=r['text'],
            support=r['support'],
            midi=n['midi'],
            start=n['start'],
            duration=n['duration'],
            **({'spoken': True} if n.get('vocalDelivery') == 'spoken' else {}),
        )
        for r in rows
        for n in [notes[r['noteId']]]
    ]
    label = dict(version=VERSION, partId=PART, uploadSha256=upload, words=words)
    return {
        **project,
        'source': {
            **source,
            'analysis': {
                **analysis,
                'sungWords': label,
                'transforms': [
                    *analysis.get('transforms', []),
                    f'本机从录音辨认出 {len(words)} 处候选唱词。生成阿卡贝拉谱时仅标在对应的主唱音上，请听校。',
                ],
            },
        },
    }


def attach(directory, project, request, status):
    """Optional step. Cancellation still cancels the job. Never silently edit the lead."""
    upload = request.get('uploadSha256')
    if request.get('lyrics_lrc', '').strip() or not _eligible(project, upload):
        return project
    try:
        model = local_model()
        if not model:
            return project
        status.update(99, 'sung-words', '正在本机对照原唱与人声分轨，给主唱匹配唱词。')
        run_helper(
            [sys.executable, '-m', 'server.local_words', str(directory.resolve()), str(model)],
            directory / 'game/words.log',
            status,
            timeout=900,
        )
        data = read_json(directory / 'game/sung-words.json')
        streams = data['streams']
        if (
            data['version'] != VERSION
            or 'vocals' not in streams
            or any(
                name not in FILES or rec['sha256'] != file_sha256(directory / FILES[name])
                for name, rec in streams.items()
            )
        ):
            raise ValueError('Unbound ASR stream')
        timing = read_json(directory / 'game/score-evidence.json')['details']['timing']
        rows = suggestions(project, upload, streams['vocals']['sha256'], timing, streams)
        atomic_json(
            directory / 'game/word-placement.json',
            dict(
                version=VERSION,
                uploadSha256=upload,
                modelSha256=file_sha256(model / 'weights.safetensors'),
                matches=rows,
            ),
        )
        status.check_cancelled()
        return with_suggestions(project, rows)
    except Cancelled:
        raise
    except Exception:
        logging.exception('Optional sung-word recognition failed')
        source = project['source']
        return {
            **project,
            'source': {
                **source,
                'warnings': [*source.get('warnings', []), '本机唱词识别未完成，已保留无词主唱。'],
            },
        }


if __name__ == '__main__':
    _recognize(Path(sys.argv[1]), Path(sys.argv[2]))
