#!/usr/bin/env python3
"""Offline two-voice separation probe. Neither output denotes the lead singer."""
import argparse
import hashlib
import json
import math
from importlib.metadata import version
from pathlib import Path

import numpy as np
import soundfile as sf


RATE = 24000
WEIGHTS = 'a30664172d0feb8875e1672be5bb6073a97aa8f3bcaa33255f540d4a1e8396f6'
SETTINGS = '84bced82f1a78ed1a41a36228f8fc003784a84d46fbdaf79615a5eebe1e5bca3'
SNAPSHOT = 'Cyru5/MedleyVox@5c9e4e0d909e5a006c992b3422901ed416f4e57f'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_mono(path, start=0., end=None):
    with sf.SoundFile(path) as f:
        sr = f.samplerate
        if f.channels not in (1, 2) or not math.isfinite(start) or start < 0:
            raise ValueError('Expected mono/stereo audio and a nonnegative finite start')
        if end is not None and not math.isfinite(end):
            raise ValueError('Expected a finite end')
        a, b = round(start * sr), f.frames if end is None else round(end * sr)
        if b > f.frames or b - a < math.ceil(.4 * sr):
            raise ValueError('Interval outside the source or shorter than one loudness block')
        f.seek(a)
        samples = f.read(b - a, dtype='float32', always_2d=True)
    if len(samples) != b - a or not np.isfinite(samples).all():
        raise ValueError('Incomplete or non-finite source')
    return samples.mean(axis=1), sr, a, b


def load_model(directory):
    weights, settings = directory / 'vocals.pth', directory / 'vocals.json'
    if digest(weights) != WEIGHTS or digest(settings) != SETTINGS:
        raise ValueError('Unrecognized MedleyVox checkpoint/config fingerprint')
    import torch
    from asteroid.masknn import TDConvNet
    from asteroid.models.base_models import BaseEncoderMaskerDecoder, _shape_reconstructed, _unsqueeze_to_3d
    from asteroid.utils.torch_utils import jitable_shape, pad_x_to_y
    from asteroid_filterbanks import make_enc_dec

    class ConsistentDuet(BaseEncoderMaskerDecoder):
        def forward(self, wav):
            shape = jitable_shape(wav)
            wav = _unsqueeze_to_3d(wav)
            encoded = self.forward_encoder(wav)
            mask = self.forward_masker(encoded)
            decoded = self.forward_decoder(self.apply_masks(encoded, mask))
            out = _shape_reconstructed(pad_x_to_y(decoded, wav), shape)
            return out + (wav - out.sum(dim=1, keepdim=True)) / out.shape[1]

    args = json.loads(settings.read_text())['args']
    encoder, decoder = make_enc_dec('torch_stft', n_filters=args['nfft'], kernel_size=args['nfft'],
                                    stride=args['nhop'], sample_rate=RATE)
    mask = TDConvNet(in_chan=encoder.n_feats_out, n_src=2, **{k: args[k] for k in
                     ('n_blocks', 'n_repeats', 'bn_chan', 'hid_chan', 'skip_chan', 'mask_act')})
    model = ConsistentDuet(encoder, mask, decoder, encoder_activation=args['encoder_activation'])
    checkpoint = torch.load(weights, map_location='cpu', weights_only=True)
    prefix = 'ema_model.module.'
    model.load_state_dict({k[len(prefix):]: v for k, v in checkpoint.items() if k.startswith(prefix)}, strict=True)
    return model.eval()


def write_branches(directory, output, expected_frames):
    if expected_frames <= 0 or output.shape != (2, expected_frames) or not np.isfinite(output).all():
        raise ValueError('Did not obtain two complete finite branches')
    records = {}
    for lane, samples in zip(('x', 'y'), output):
        path = directory / f'branch-{lane}.wav'
        with path.open('xb') as f:
            sf.write(f, samples, RATE, format='WAV', subtype='FLOAT')
        records[lane] = {'file': path.name, 'sha256': digest(path)}
    return records


def run(audio, weights, out, start=0., end=None, expected_sha=None):
    if out.exists():
        raise FileExistsError('Use a new output directory; preserve earlier candidates')
    source_sha = digest(audio)
    if expected_sha is not None and expected_sha != source_sha:
        raise ValueError('Unexpected input fingerprint')
    from librosa import resample
    from pyloudnorm import Meter
    import torch

    torch.set_num_threads(4)
    model = load_model(weights)
    mono, sr, a, b = read_mono(audio, start, end)
    y = resample(mono, orig_sr=sr, target_sr=RATE, res_type='soxr_hq')
    level = Meter(RATE).integrated_loudness(y)
    if not np.isfinite(level):
        raise ValueError('Cannot normalize gated silence; no singer conclusion')
    gain = -24. - level
    # Match the evaluated adapter, including Asteroid's one common output scale.
    mult, restore = 10 ** (gain / 20) - 1e-5, 10 ** (-gain / 20) - 1e-5
    wave = torch.from_numpy(np.ascontiguousarray(y * mult, dtype=np.float32))[None, None, :]
    with torch.inference_mode():
        estimate = model.separate(wave).cpu().numpy()[0] * restore
    if digest(audio) != source_sha:
        raise ValueError('Source changed during inference')
    out.mkdir(parents=True, mode=0o700, exist_ok=False)
    branches = write_branches(out, estimate, len(y))
    receipt = {'version': 'anonymous-duet-probe-1', 'snapshot': SNAPSHOT, 'weightsSha256': WEIGHTS,
               'settingsSha256': SETTINGS, 'runnerSha256': digest(Path(__file__)), 'modelState': 'EMA',
               'inputSha256': source_sha, 'inputSampleRate': sr, 'startFrame': a, 'endFrame': b,
               'foldDown': 'channel-mean', 'resample': 'soxr_hq', 'inputLUFS': float(level),
               'targetInputLUFS': -24, 'outputSampleRate': RATE, 'framesPerBranch': len(y),
               'singlePass': True, 'branches': branches, 'claimsSingerIdentity': False,
               'runtime': {k: version(k) for k in ('torch', 'asteroid', 'asteroid-filterbanks',
                                                   'pyloudnorm', 'librosa', 'soxr', 'soundfile')}}
    with (out / 'receipt.json').open('x') as f:
        json.dump(receipt, f, indent=2, allow_nan=False)
        f.write('\n')
    return receipt


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('audio', type=Path, help='One isolated total-vocal recording')
    cli.add_argument('weights', type=Path, help='Directory with the pinned vocals.json and vocals.pth')
    cli.add_argument('out', type=Path, help='New local directory, never a project or job directory')
    cli.add_argument('--start', type=float, default=0., help='Start in source seconds')
    cli.add_argument('--end', type=float, help='Exclusive end in source seconds; default: native file end')
    cli.add_argument('--expected-sha', help='Required source fingerprint when replaying a frozen run')
    args = cli.parse_args()
    run(args.audio, args.weights, args.out, args.start, args.end, args.expected_sha)
