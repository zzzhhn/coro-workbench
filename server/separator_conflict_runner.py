"""Run the optional, pre-provisioned research separator locally; never fetch models."""

from contextlib import ExitStack
from pathlib import Path
import sys
import time

import numpy as np
import soundfile as sf
import subprocess

from .separator_agreement import CHUNK_FRAMES, analyze_window, merge_grids, scan_grid
from .separator_conflict import CONFIG_SHA, MODEL_SHA, VERSION, digest
from .storage import atomic_json

ENGINE_REVISION = "25f44ffb55ee3c301281bba21b2d6d311cb69ae2"


def run(directory, models, source_hash):
    import torch
    import yaml
    from ml_collections import ConfigDict

    source, lead, backing = [
        directory / f"stem-{branch}.wav" for branch in ("vocals", "lead", "backing")
    ]
    weights = models / "karaoke-becruily/mel_band_roformer_karaoke_becruily.ckpt"
    yaml_file = weights.with_name("config_karaoke_becruily.yaml")
    if (
        digest(source) != source_hash
        or digest(weights) != MODEL_SHA
        or digest(yaml_file) != CONFIG_SHA
    ):
        raise ValueError(
            "Local vocal input, research weights, or model configuration fingerprint mismatch"
        )
    frames = sf.info(source).frames
    grids = scan_grid(frames)
    output = directory / "separator-crosscheck/result.json"
    if output.exists():
        raise FileExistsError("Use a new analysis, not a previously completed result")
    spans = [[], []]
    coverage = [[], []]
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    started = time.monotonic()
    if all(grids):
        # Load the pinned local model in the isolated Mel-Band environment, not the API process.
        engine = models / "melband-roformer/source"
        revision = subprocess.check_output(
            ["git", "-C", str(engine), "rev-parse", "HEAD"], text=True
        ).strip()
        if revision != ENGINE_REVISION:
            raise ValueError("Unexpected second-separator implementation revision")
        sys.path.insert(0, str(engine))
        from utils import get_model_from_config

        conf = ConfigDict(yaml.load(yaml_file.read_text(), Loader=yaml.FullLoader))
        if conf.audio.chunk_size != CHUNK_FRAMES or conf.audio.sample_rate != 44100:
            raise ValueError("Unexpected research model input clock")
        model = get_model_from_config("mel_band_roformer", conf)
        model.load_state_dict(
            torch.load(weights, map_location="cpu", weights_only=True)
        )
        model = model.eval().to(device)
        torch.set_num_threads(4)
        with ExitStack() as stack, torch.inference_mode():
            sources = [
                stack.enter_context(sf.SoundFile(p)) for p in (source, lead, backing)
            ]
            for grid, starts in enumerate(grids):
                for start in starts:
                    values = []
                    for stream in sources:
                        stream.seek(start)
                        wave = stream.read(
                            CHUNK_FRAMES, always_2d=True, dtype="float64"
                        )
                        if wave.shape != (CHUNK_FRAMES, 2):
                            raise ValueError("Truncated or unrelated separator output")
                        values.append(wave)
                    inputs = np.ascontiguousarray(values[0].T, dtype="float32")
                    pair = (
                        model(torch.from_numpy(inputs).unsqueeze(0).to(device))[0]
                        .cpu()
                        .numpy()
                    )
                    if (
                        pair.shape != (2, 2, CHUNK_FRAMES)
                        or not np.isfinite(pair).all()
                    ):
                        raise ValueError("Unexpected second-separator output")
                    origin = start / 44100
                    spans[grid].extend(
                        analyze_window([*values, pair[0].T, pair[1].T], 44100, origin)
                    )
                    coverage[grid].append((origin + 0.5, origin + 10.5))
    if digest(source) != source_hash:
        raise ValueError("Vocal audio changed while checking separator correspondence")
    atomic_json(
        output,
        {
            "version": VERSION,
            "inputSha256": source_hash,
            "modelSha256": MODEL_SHA,
            "configSha256": CONFIG_SHA,
            "engineRevision": ENGINE_REVISION,
            "sourceFrames": frames,
            "sampleRate": 44100,
            "durationSeconds": frames / 44100,
            "device": device,
            "elapsedSeconds": round(time.monotonic() - started, 2),
            "windows": sum(map(len, grids)),
            "covered": merge_grids(*coverage),
            "intervals": merge_grids(*spans, minimum=0.30),
            "claimsSingerIdentity": False,
            "usesNotes": False,
        },
    )


if __name__ == "__main__":
    run(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
