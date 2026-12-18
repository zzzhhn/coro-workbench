"""Distinguish a detached voice-over from pitched singing in a fresh decode."""
from collections import Counter
import logging

import numpy as np

from .lead_recovery import _rows
from .storage import Cancelled

VERSION = 'detached-speech-2'


def _sections(rows, beat):
    # Use the actual performance clock: quantization would make speech appear
    # just as regular as a sung or rapped rhythm.
    cuts = [0] + [i for i in range(1, len(rows))
                  if rows[i]['start'] - rows[i-1]['end'] >= max(1.5, 3*beat)] + [len(rows)]
    for start, end in zip(cuts, cuts[1:]):
        group = rows[start:end]
        if len(group) < 32 or group[-1]['end'] - group[0]['start'] < 16:
            continue
        other = [r['midi'] for r in rows[:start]+rows[end:] if r['note'].get('vocalDelivery') != 'spoken']
        if len(other) < 64 or len(other) < len(group):
            continue
        pitches = np.array([r['midi'] for r in group])
        if abs(np.median(pitches)-np.median(other)) < 10:
            continue
        # Learn the song's pitch vocabulary from elsewhere, not a fixed key.
        common = Counter(p % 12 for p in other).most_common(7)
        if sum(count for _, count in common) < .90*len(other):
            continue
        in_key = float(np.mean(np.isin(pitches % 12, [pc for pc, _ in common])))
        times = np.array([row['start'] for row in group])
        pulse = max(float(abs(np.mean(np.exp(2j*np.pi*times*n/beat)))) for n in (1, 2, 4))
        if in_key > .75 or pulse > .35 or any(r['end']-r['start'] > max(.75, beat*1.5) for r in group):
            continue
        yield group, dict(pitchClassShare=round(in_key, 4), pulseStrength=round(pulse, 4))


def _classify(path, starts, check):
    from .config import MODELS_DIR
    from .stem_signal import samples
    model_path = MODELS_DIR / 'ast'
    if not (model_path/'model.safetensors').is_file():
        return []
    import torch
    from transformers import ASTFeatureExtractor, ASTForAudioClassification
    check()
    extractor = ASTFeatureExtractor.from_pretrained(str(model_path), local_files_only=True)
    model = ASTForAudioClassification.from_pretrained(str(model_path), local_files_only=True,
                                                       use_safetensors=True).eval()
    rate = 16000
    mono = samples(path, rate, check)
    labels = model.config.label2id
    out = []
    for t in starts:
        check()
        start = round(t*rate)
        segment = mono[start:start+10*rate]
        if len(segment) != 10*rate or not np.isfinite(segment).all():
            return []
        values = extractor(segment, sampling_rate=rate, return_tensors='pt')
        with torch.inference_mode():
            scores = model(**values).logits.sigmoid()[0]
        out.append({k: float(scores[labels[k]]) for k in ('Speech', 'Singing', 'Rapping', 'Choir', 'Humming')})
    return out


def _stability(contour, a, b):
    """Fraction of voiced frame pairs staying within half a semitone over 100ms."""
    t, hz, act = (contour[key] for key in ('time', 'f0', 'activation'))
    if (len(t) < 20 or t.shape != hz.shape or t.shape != act.shape or np.any(np.diff(t) <= 0)
            or t[-1] < b-.08 or not all(np.isfinite(v).all() for v in (t, hz, act))):
        return None
    left = np.flatnonzero((t >= a) & (t < b-.1) & (act >= .5) & (hz > 55))
    right = np.minimum(np.searchsorted(t, t[left]+.099), len(t)-1)
    keep = (act[right] >= .5) & (hz[right] > 55) & (t[right]-t[left] < .12)
    if np.count_nonzero(keep) < 100:
        return None
    return float(np.mean(np.abs(12*np.log2(hz[right[keep]]/hz[left[keep]])) < .5))


def _speech(windows, count):
    # AudioSet activations are not calibrated probabilities. Require high
    # contrast in every window on both inputs, not a high mean on one stem.
    for w in windows:
        singing = max(w[k] for k in ('Singing', 'Rapping', 'Choir', 'Humming'))
        if not (w['Speech'] >= .4 and singing < .02 and w['Speech'] >= 20*singing):
            return False
    return len(windows) == count


def mark_narration(notes, timing, beat, directory, check, contour, *, protected=frozenset()):
    """Only change delivery, never pitch, duration, IDs or raw audio timing."""
    rows = _rows((notes, timing))
    if not rows or not contour or not 0 < beat <= 3 or any(r['note'].get('tieTo') for r in rows):
        return notes, []
    reports, marked = [], set()
    for group, evidence in _sections(rows, beat):
        if any(r['note']['id'] in protected for r in group):
            continue
        a, b = group[0]['start'], group[-1]['end']
        prior = _stability(contour, rows[0]['start'], a)
        current = _stability(contour, a, b)
        if current is None or prior is None or current > .42 or current > prior-.15:
            continue
        # Cover the whole section. Reject even one ambiguous window.
        starts = np.linspace(a, b-10, max(3, int(np.ceil((b-a)/10)))).tolist()
        try:
            windows = {}
            for stem in ('vocals', 'lead'):
                scores = _classify(directory/f'stem-{stem}.wav', starts, check)
                if not _speech(scores, len(starts)):
                    break
                windows[stem] = scores
        except Cancelled:
            raise
        except Exception:
            logging.exception('Optional local speech evidence unavailable; keeping pitched notation')
            continue
        if len(windows) != 2:
            continue
        ids = [r['note']['id'] for r in group if r['note'].get('vocalDelivery') != 'spoken']
        if not ids:
            continue
        marked.update(ids)
        reports.append(dict(version=VERSION, startSeconds=a, endSeconds=b, noteIds=ids,
                            pitchStability=current, priorPitchStability=prior,
                            model='AST AudioSet', windowStarts=starts, activations=windows, **evidence))
    if not marked:
        return notes, []
    return [dict(n, vocalDelivery='spoken') if n['id'] in marked else n for n in notes], reports
